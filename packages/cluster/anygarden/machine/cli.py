"""CLI entry point: register, connect, pair, run, status, install-systemd-unit, update, bootstrap."""

from __future__ import annotations

import asyncio
import getpass
import hashlib
import os
import socket
import subprocess
import sys
from collections.abc import Iterable, MutableMapping
from datetime import timedelta
from pathlib import Path

import click
import httpx
import structlog

from anygarden.machine import install_manifest
from anygarden.machine import pairing_crypto as pc
from anygarden.machine.agent_root_lock import AgentRootInUseError, AgentRootLock
from anygarden.machine.config import (
    DATA_DIR_ENV,
    MachineConfig,
    MachinePaths,
    load_token,
    save_connection,
    save_token,
)
from anygarden.machine.daemon import MachineDaemon
from anygarden.machine.detector import detect_engines
from anygarden.machine.discovery import discover
from anygarden.machine.link_code import (
    InvalidMachineConnection,
    check_machine_token,
    machine_ws_url,
)
from anygarden.machine.pairing_client import (
    PairingClientError,
    PairingResult,
    PairingSession,
    save_paired_connection,
)
from anygarden.machine.updater import run_update
from anygarden.machine.workspace_registry import WorkspaceRegistry
from anygarden.observability.logging import (
    BestEffortPrintLoggerFactory,
    settle_standard_streams,
)

log = structlog.get_logger()


# ── Engine PATH handling (#545) ───────────────────────────────────────
#
# Engine CLIs are installed to per-user locations that systemd user
# units do not put on PATH by default: claude/codex land in
# ``~/.local/bin`` and gemini in ``/usr/local/bin``. The detector uses
# ``shutil.which`` against the live process PATH, so a daemon started
# from a minimal-PATH unit finds 0 engines while a login shell finds
# all 3. These helpers keep both the generated unit and the running
# daemon aligned with where the CLIs actually live.


def _wellknown_engine_dirs() -> list[Path]:
    """User bin dirs where engine CLIs are installed.

    ``~`` is expanded via ``Path.home()`` because systemd
    ``Environment=`` lines do not perform tilde expansion.
    """
    return [Path.home() / ".local" / "bin", Path("/usr/local/bin")]


def _dedup_path(entries: Iterable[str]) -> str:
    """Join PATH entries with ``:`` preserving order, dropping empties/dups."""
    seen: set[str] = set()
    ordered: list[str] = []
    for entry in entries:
        if not entry or entry in seen:
            continue
        seen.add(entry)
        ordered.append(entry)
    return ":".join(ordered)


def build_systemd_path() -> str:
    """Build the ``PATH`` value baked into the systemd unit.

    Combines the interpreter's bin dir, the install-time shell PATH
    (where the engine CLIs were already detectable), the well-known
    user bin dirs, and the base system dirs — deduped, order-preserving.
    Capturing the install-time PATH gives parity with the shell that
    detects all engines, covering arbitrary install locations
    (nvm/asdf/custom prefixes), not just the two well-known dirs.
    """
    entries = [
        str(Path(sys.executable).parent),
        *os.environ.get("PATH", "").split(":"),
        *(str(d) for d in _wellknown_engine_dirs()),
        "/usr/bin",
        "/bin",
    ]
    return _dedup_path(entries)


def ensure_engine_paths(environ: MutableMapping[str, str] | None = None) -> None:
    """Append well-known engine bin dirs to ``PATH`` if missing (idempotent).

    Augments the live process PATH so ``shutil.which`` in the detector —
    and any spawned agent that copies ``os.environ`` — can find the
    engine CLIs even when the daemon was launched from a systemd unit
    with a pinned minimal PATH (including already-deployed units, which
    self-heal on restart without re-running ``install-systemd-unit``).
    """
    if environ is None:
        environ = os.environ
    current = environ.get("PATH", "")
    parts = current.split(":") if current else []
    existing = set(parts)
    for engine_dir in _wellknown_engine_dirs():
        as_str = str(engine_dir)
        if as_str not in existing:
            parts.append(as_str)
            existing.add(as_str)
    environ["PATH"] = ":".join(parts)


def _data_dir_option(func):
    """``--data-dir``: keep this daemon's state apart from another daemon (#848)."""
    return click.option(
        "--data-dir",
        "data_dir",
        type=click.Path(file_okay=False, path_type=Path),
        default=None,
        envvar=DATA_DIR_ENV,
        help=(
            "Directory for this daemon's connection, token and agent state "
            "(default: ~/.anygarden). Use a separate one to serve another "
            "server from a computer that already runs an AnyGarden node."
        ),
    )(func)


def _paths(data_dir: Path | None) -> MachinePaths:
    try:
        return MachinePaths.for_data_dir(data_dir)
    except ValueError as exc:
        raise click.BadParameter(str(exc), param_hint="--data-dir") from exc


def _where(paths: MachinePaths) -> str:
    return str(paths.data_dir) if paths.data_dir else "~/.anygarden"


@click.group()
def main() -> None:
    """Anygarden Machine Daemon - manages agent subprocesses."""
    structlog.configure(
        processors=[
            structlog.dev.ConsoleRenderer(),
        ],
        wrapper_class=structlog.make_filtering_bound_logger(20),  # INFO
        # A full disk must not turn a log line into a failed drain/shutdown.
        logger_factory=BestEffortPrintLoggerFactory(),
    )


@main.command()
@click.option(
    "--server",
    required=True,
    help="Anygarden server URL (e.g. https://anygarden.example.com)",
)
@click.option("--name", required=True, help="Human-readable machine name")
def register(server: str, name: str) -> None:
    """Register this machine with a Anygarden server."""
    # Step 1: Authenticate user
    click.echo("Authenticate with Anygarden server:")
    email = click.prompt("  Email")
    password = getpass.getpass("  Password: ")

    base_url = server.rstrip("/")
    try:
        with httpx.Client(timeout=30) as client:
            # Get JWT
            resp = client.post(
                f"{base_url}/api/v1/auth/login",
                json={"email": email, "password": password},
            )
            resp.raise_for_status()
            jwt_token = resp.json()["token"]

            # Step 2: Detect engines
            click.echo("Detecting available engines...")
            result = asyncio.run(detect_engines())
            capabilities = [
                {"engine": e.engine, "version": e.version, "path": e.path}
                for e in result.engines
            ]
            click.echo(f"  Found {len(capabilities)} engine(s)")
            for cap in capabilities:
                click.echo(f"    - {cap['engine']} ({cap['version']})")

            # Step 3: Register machine
            resp = client.post(
                f"{base_url}/api/v1/machines",
                json={
                    "name": name,
                    "capabilities": capabilities,
                },
                headers={"Authorization": f"Bearer {jwt_token}"},
            )
            resp.raise_for_status()
            data = resp.json()
            machine_id = data.get("id") or data.get("machine_id")
            machine_token = data["machine_token"]

    except httpx.HTTPStatusError as exc:
        click.echo(f"Error: Server returned {exc.response.status_code}", err=True)
        sys.exit(1)
    except httpx.RequestError as exc:
        click.echo(f"Error: Could not connect to server: {exc}", err=True)
        sys.exit(1)

    # Step 4: Save config and token
    # Determine WS URL from server base
    ws_url = base_url.replace("https://", "wss://").replace("http://", "ws://")
    ws_url = f"{ws_url}/ws/machines/{machine_id}"

    config = MachineConfig(
        machine_id=machine_id,
        name=name,
        server_url=ws_url,
    )
    config.save()
    save_token(machine_token)

    click.echo(f"Registered! machine_id={machine_id}")
    click.echo("Config saved to ~/.anygarden/machine.toml")
    click.echo("Token saved to ~/.anygarden/machine.token (chmod 600)")


@main.command()
@click.option(
    "--server", required=True, help="HTTP(S) URL of the existing Anygarden server"
)
@click.option(
    "--machine-id", required=True, help="Existing machine ID shown in the web UI"
)
@click.option("--name", default="", help="Optional machine display name")
@click.option(
    "--replace",
    is_flag=True,
    help="Replace a different connection saved for this OS account",
)
@_data_dir_option
def connect(
    server: str, machine_id: str, name: str, replace: bool, data_dir: Path | None
) -> None:
    """Save an existing web-issued machine connection; prompt privately for its token."""
    paths = _paths(data_dir)
    try:
        ws_url = machine_ws_url(server, machine_id)
    except InvalidMachineConnection as exc:
        hint = "--server" if exc.field == "server" else "--machine-id"
        raise click.BadParameter(str(exc), param_hint=hint) from exc
    try:
        existing = MachineConfig.load(paths.config)
    except Exception as exc:
        raise click.ClickException(
            "The saved machine configuration could not be read; repair it before replacing the connection"
        ) from exc
    different = bool(
        existing.machine_id
        and (existing.machine_id != machine_id or existing.server_url != ws_url)
    )
    if different and not replace:
        raise click.ClickException(
            "A different machine connection is already saved. Use --replace only if this computer should replace that connection."
        )
    try:
        token = check_machine_token(click.prompt("Machine token", hide_input=True))
    except InvalidMachineConnection as exc:
        raise click.ClickException(str(exc)) from exc
    config = MachineConfig(
        machine_id=machine_id,
        name=name or machine_id,
        server_url=ws_url,
        labels=existing.labels if not different else {},
    )
    try:
        save_connection(config, token, paths)
    except OSError as exc:
        raise click.ClickException(
            "Could not save the machine connection. Check local configuration directory permissions."
        ) from exc
    click.echo(
        f"Connection saved to {paths.config} and {paths.token} (private files)."
    )
    click.echo(f"Start or restart with: anygarden machine run{_data_dir_arg(paths)}")


def _data_dir_arg(paths: MachinePaths) -> str:
    return f" --data-dir {paths.data_dir}" if paths.data_dir else ""


# ── LAN pairing (#1081) ──────────────────────────────────────────────

PAIRING_POLL_SECONDS = 2.0


def _stdin_is_tty() -> bool:
    return sys.stdin.isatty()


def _choose_server(server: str | None) -> str:
    """The base URL to pair with: *server* as given, else one found on the LAN."""
    if server:
        try:
            machine_ws_url(server, "probe")
        except InvalidMachineConnection as exc:
            raise click.BadParameter(str(exc), param_hint="--server") from exc
        return server.strip().rstrip("/")
    click.echo("Looking for anygarden servers on this network...")
    found = asyncio.run(discover())
    if not found:
        raise click.ClickException(
            "No anygarden server found on this network. An admin can turn on "
            "pairing under Admin > Machines (or run `anygarden pairing enable`). "
            "If the server is on another network, pass --server http://HOST:PORT."
        )
    if len(found) == 1:
        only = found[0]
        if not click.confirm(
            f"Found {only.name} ({only.address}:{only.port}). Send a connection request?",
            default=True,
        ):
            raise click.ClickException("Cancelled.")
        return only.base_url
    for index, item in enumerate(found, 1):
        click.echo(f"  {index}. {item.name} ({item.address}:{item.port})")
    choice = click.prompt("Server number", type=click.IntRange(1, len(found)))
    return found[choice - 1].base_url


async def _pair_with(base_url: str, name: str, hostname: str) -> PairingResult:
    async with httpx.AsyncClient(timeout=10) as http:
        session = PairingSession(http, base_url)
        code = await session.begin(name=name, hostname=hostname)
        try:
            server = session.server_name or base_url
            click.echo(f"\nConnection request sent to {server}.")
            click.echo(f"\n    Confirmation code: {pc.format_code(code)}\n")
            click.echo(
                "Check that the server shows the same code: Admin > Machines in the "
                "web UI, or `anygarden pairing list` on the server."
            )
            same = await asyncio.to_thread(
                click.confirm, "Does the server show the same code?", default=False
            )
            if not same:
                raise click.ClickException(
                    "Cancelled: the code was not confirmed. Nothing was saved."
                )
            await session.confirm()
            click.echo("Waiting for an admin to approve this machine... (Ctrl+C cancels)")
            while True:
                result = await session.poll()
                if result is not None:
                    return result
                await asyncio.sleep(PAIRING_POLL_SECONDS)
        except BaseException:
            await session.cancel()
            raise


def _pair_and_save(
    server: str | None, name: str, replace: bool, paths: MachinePaths
) -> None:
    try:
        existing = MachineConfig.load(paths.config)
    except Exception as exc:
        raise click.ClickException(
            "The saved machine configuration could not be read; repair it before pairing"
        ) from exc
    if existing.machine_id and not replace:
        raise click.ClickException(
            "A machine connection is already saved. Use --replace only if this "
            "computer should replace that connection."
        )
    if not _stdin_is_tty():
        raise click.ClickException(
            "Pairing asks you to compare a code, so it needs an interactive terminal."
        )
    base_url = _choose_server(server)
    hostname = socket.gethostname()
    display_name = name.strip() or hostname
    try:
        result = asyncio.run(_pair_with(base_url, display_name, hostname))
    except PairingClientError as exc:
        raise click.ClickException(str(exc)) from exc
    try:
        save_paired_connection(result, base_url, display_name, paths)
    except OSError as exc:
        raise click.ClickException(
            "Could not save the machine connection. Check local configuration directory permissions."
        ) from exc
    click.echo(f"Approved. Connection saved to {paths.config} and {paths.token} (private files).")


@main.command()
@click.option(
    "--server",
    default=None,
    help="HTTP(S) URL of the server; without it, look for one on this network",
)
@click.option("--name", default="", help="Machine display name (default: hostname)")
@click.option(
    "--replace",
    is_flag=True,
    help="Replace a different connection saved for this OS account",
)
@_data_dir_option
def pair(server: str | None, name: str, replace: bool, data_dir: Path | None) -> None:
    """Connect to a server by comparing a code instead of copying a token."""
    paths = _paths(data_dir)
    _pair_and_save(server, name, replace, paths)
    click.echo(f"Start or restart with: anygarden machine run{_data_dir_arg(paths)}")


@main.command()
@click.option(
    "--config",
    "config_path",
    type=click.Path(exists=True),
    default=None,
    help="Config file path (default: ~/.anygarden/machine.toml)",
)
@click.option(
    "--server", default=None, help="Server WS URL override (e.g. ws://host:8000)"
)
@click.option(
    "--token",
    default=None,
    help="Machine token override (or use ~/.anygarden/machine.token)",
)
@click.option("--machine-id", default=None, help="Machine ID override")
@_data_dir_option
def run(
    config_path: str | None,
    server: str | None,
    token: str | None,
    machine_id: str | None,
    data_dir: Path | None,
) -> None:
    """Run the machine daemon (connects to server via WebSocket)."""
    paths = _paths(data_dir)
    # #545 — augment PATH before anything spawns/detects so engine CLIs
    # in ~/.local/bin and /usr/local/bin are visible even when launched
    # from a systemd unit with a pinned minimal PATH.
    ensure_engine_paths()

    # Try loading config file, but allow all-CLI usage
    try:
        path = Path(config_path) if config_path else paths.config
        config = MachineConfig.load(path)
    except Exception:
        config = MachineConfig(machine_id="", name="", server_url="")

    file_token = None
    try:
        file_token = load_token(paths.token)
    except Exception:
        pass

    # CLI overrides
    final_id = machine_id or config.machine_id
    final_server = server or config.server_url
    final_token = token or file_token

    # #1081 — nothing saved or given: pair on the spot when someone is at
    # the terminal; a service manager still gets the error below.
    # (``server_url`` has a default, so only explicit inputs count.)
    if not (final_id or server or final_token or config_path) and _stdin_is_tty():
        click.echo("This machine is not connected to a server yet.")
        _pair_and_save(None, "", False, paths)
        config = MachineConfig.load(paths.config)
        final_id, final_server = config.machine_id, config.server_url
        final_token = load_token(paths.token)

    # Build WS URL if HTTP URL given
    if final_server and final_server.startswith("http"):
        final_server = final_server.replace("https://", "wss://").replace(
            "http://", "ws://"
        )
    # Append /ws/machines/{id} if not already present
    if final_server and "/ws/machines/" not in final_server and final_id:
        final_server = f"{final_server.rstrip('/')}/ws/machines/{final_id}"

    if not final_id:
        click.echo(
            "Error: No machine_id. Run 'anygarden machine pair' or pass --machine-id.",
            err=True,
        )
        sys.exit(1)
    if not final_server:
        click.echo(
            "Error: No server URL. Run 'anygarden machine register' or pass --server.",
            err=True,
        )
        sys.exit(1)
    if not final_token:
        click.echo(
            "Error: No token. Run 'anygarden machine register' or pass --token.",
            err=True,
        )
        sys.exit(1)

    lock = AgentRootLock(paths.agents_root)
    try:
        lock.acquire()
    except AgentRootInUseError as exc:
        click.echo(f"Error: {exc}", err=True)
        sys.exit(1)

    click.echo(f"Starting daemon: machine_id={final_id}, server={final_server}")
    daemon = MachineDaemon(
        server_url=final_server,
        machine_id=final_id,
        machine_token=final_token,
        labels=config.labels if hasattr(config, "labels") else {},
        token_path=paths.token,
        agent_dirs_root=paths.agents_root,
        workspace_registry_path=paths.workspace_registry,
        workspace_signing_key_path=paths.signing_key,
    )
    try:
        asyncio.run(daemon.run())
    except KeyboardInterrupt:
        try:
            click.echo("Daemon stopped.")
        except OSError:  # full disk: the stop notice is best effort
            pass
    finally:
        lock.release()
    # A clean stop must exit 0 even when a full disk left unflushable log
    # bytes behind (the interpreter's failing exit flush would make it 120).
    settle_standard_streams()


@main.command()
@_data_dir_option
def status(data_dir: Path | None) -> None:
    """Show machine status from the server."""
    paths = _paths(data_dir)
    config = MachineConfig.load(paths.config)
    token = load_token(paths.token)

    if not config.machine_id or not token:
        click.echo(
            "Error: Not registered. Run 'anygarden machine register' first.", err=True
        )
        sys.exit(1)

    # Derive HTTP base URL from WS URL
    base_url = config.server_url.replace("wss://", "https://").replace(
        "ws://", "http://"
    )
    base_url = base_url.rsplit("/ws/", 1)[0]

    try:
        with httpx.Client(timeout=15) as client:
            resp = client.get(
                f"{base_url}/api/v1/machines/{config.machine_id}",
                headers={"Authorization": f"Bearer {token}"},
            )
            resp.raise_for_status()
            data = resp.json()
    except httpx.HTTPStatusError as exc:
        click.echo(f"Error: Server returned {exc.response.status_code}", err=True)
        sys.exit(1)
    except httpx.RequestError as exc:
        click.echo(f"Error: Could not connect: {exc}", err=True)
        sys.exit(1)

    click.echo(f"Machine: {data.get('name', config.name)} ({config.machine_id})")
    click.echo(f"Status:  {data.get('status', 'unknown')}")
    agents = data.get("running_agents", [])
    click.echo(f"Agents:  {len(agents)} running")
    for agent in agents:
        click.echo(
            f"  - {agent.get('agent_id', '?')} (engine={agent.get('engine', '?')})"
        )


@main.group("workspace")
@click.option(
    "--node-data-dir",
    type=click.Path(exists=True, file_okay=False, path_type=Path),
    default=None,
    help="Integrated node data directory used by 'anygarden start --data-dir' (omit for a remote daemon)",
)
@_data_dir_option
@click.pass_context
def workspace(
    ctx: click.Context, node_data_dir: Path | None, data_dir: Path | None
) -> None:
    """Manage machine-local external workspace registrations."""
    if node_data_dir and data_dir:
        raise click.UsageError("Use either --node-data-dir or --data-dir, not both")
    ctx.ensure_object(dict)
    ctx.obj["workspace_registry"] = (
        node_data_dir / "workspace-registry.json"
        if node_data_dir
        else _paths(data_dir).workspace_registry
    )


def _workspace_registry(explicit: Path | None) -> WorkspaceRegistry:
    context = click.get_current_context()
    return WorkspaceRegistry(explicit or (context.obj or {}).get("workspace_registry"))


@workspace.command("register")
@click.argument("root", type=click.Path(exists=True, file_okay=False, path_type=Path))
@click.option("--label", required=True, help="Redacted label shown in the room banner")
@click.option(
    "--max-mode",
    type=click.Choice(["read", "write"]),
    default="read",
    show_default=True,
)
@click.option(
    "--allow",
    "allowlist",
    multiple=True,
    required=True,
    help="Allowed relative path (repeatable; .git and credential paths are denied)",
)
@click.option("--expires-in", type=int, default=86400, show_default=True)
@click.option("--registry", type=click.Path(path_type=Path), default=None, hidden=True)
def workspace_register(
    root: Path,
    label: str,
    max_mode: str,
    allowlist: tuple[str, ...],
    expires_in: int,
    registry: Path | None,
) -> None:
    """Register ROOT locally and print its opaque workspace ID."""

    try:
        row = _workspace_registry(registry).register(
            root,
            label=label,
            max_mode=max_mode,  # type: ignore[arg-type]
            allowlist=list(allowlist),
            expires_in=timedelta(seconds=expires_in),
        )
    except (KeyError, OSError, ValueError, subprocess.SubprocessError) as exc:
        raise click.ClickException(str(exc)) from exc
    click.echo(row.workspace_id)


@workspace.command("list")
@click.option("--registry", type=click.Path(path_type=Path), default=None, hidden=True)
def workspace_list(registry: Path | None) -> None:
    """List active redacted registrations; canonical paths are never printed."""

    try:
        rows = _workspace_registry(registry).list_descriptors()
    except ValueError as exc:
        raise click.ClickException(str(exc)) from exc
    for row in rows:
        click.echo(
            f"{row['workspace_id']}\t{row['label']}\t{row['max_mode']}\t"
            f"{row['expires_at']}"
        )


@workspace.command("consent")
@click.argument("workspace_id")
@click.option("--agent-id", required=True)
@click.option("--room-id", required=True)
@click.option("--mode", type=click.Choice(["read", "write"]), required=True)
@click.option("--expires-in", type=int, default=600, show_default=True)
@click.option("--registry", type=click.Path(path_type=Path), default=None, hidden=True)
def workspace_consent(
    workspace_id: str,
    agent_id: str,
    room_id: str,
    mode: str,
    expires_in: int,
    registry: Path | None,
) -> None:
    """Mint one scoped, short-lived one-way consent proof."""

    try:
        proof = _workspace_registry(registry).issue_consent(
            workspace_id,
            agent_id=agent_id,
            room_id=room_id,
            mode=mode,  # type: ignore[arg-type]
            expires_in=timedelta(seconds=expires_in),
        )
    except (KeyError, ValueError) as exc:
        raise click.ClickException(str(exc)) from exc
    click.echo(proof)


@workspace.command("revoke")
@click.argument("workspace_id")
@click.option("--registry", type=click.Path(path_type=Path), default=None, hidden=True)
def workspace_revoke(workspace_id: str, registry: Path | None) -> None:
    """Revoke a local registration and all of its unused consents."""

    if not _workspace_registry(registry).revoke(workspace_id):
        raise click.ClickException(
            "workspace registration not found or already revoked"
        )
    click.echo("revoked")


def _service_name(paths: MachinePaths | None = None) -> str:
    """Default unit for the historical layout; one unit per data directory."""
    if paths is None or paths.data_dir is None:
        return SERVICE_NAME
    digest = hashlib.sha256(str(paths.data_dir).encode()).hexdigest()[:8]
    return f"{SERVICE_NAME}-{digest}"


def _systemd_quote(value: str) -> str:
    """Quote one ExecStart argument (spaces, quotes, ``%`` specifiers)."""
    escaped = value.replace("\\", "\\\\").replace('"', '\\"').replace("%", "%%")
    return f'"{escaped}"'


def _write_systemd_unit(paths: MachinePaths | None = None) -> Path:
    """Write the systemd user unit pointing at the current interpreter.

    ``sys.executable`` is the owned venv's python when run from a
    bootstrap install, so the unit and the update target stay aligned.
    """
    unit_dir = Path.home() / ".config" / "systemd" / "user"
    unit_dir.mkdir(parents=True, exist_ok=True)
    unit_path = unit_dir / f"{_service_name(paths)}.service"
    run_args = (
        f" --data-dir {_systemd_quote(str(paths.data_dir))}"
        if paths is not None and paths.data_dir is not None
        else ""
    )

    unit_content = f"""\
[Unit]
Description=Anygarden Machine Daemon
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart={sys.executable} -m anygarden.machine.cli run{run_args}
Restart=always
RestartSec=5
Environment=PATH={build_systemd_path()}

[Install]
WantedBy=default.target
"""
    unit_path.write_text(unit_content)
    return unit_path


@main.command("install-systemd-unit")
@_data_dir_option
def install_systemd_unit(data_dir: Path | None) -> None:
    """Generate and install a systemd user unit file."""
    paths = _paths(data_dir)
    unit_path = _write_systemd_unit(paths)
    click.echo(f"Unit file written to {unit_path}")
    click.echo("Enable and start with:")
    click.echo("  systemctl --user daemon-reload")
    click.echo(f"  systemctl --user enable --now {_service_name(paths)}")


# systemd user service name — also the console-script / distribution name.
SERVICE_NAME = "anygarden-machine"


def _restart_service(service: str = SERVICE_NAME) -> None:
    """Restart the systemd user service so the new version takes effect."""
    subprocess.run(
        ["systemctl", "--user", "restart", service],
        check=False,
    )


@main.command("update")
@click.option(
    "--version",
    "target_version",
    default=None,
    help="Pin a specific version (PEP 440); default installs the latest.",
)
@click.option(
    "--restart/--no-restart",
    default=False,
    help="Restart the systemd user service after a successful update.",
)
@_data_dir_option
def update(target_version: str | None, restart: bool, data_dir: Path | None) -> None:
    """Update the machine daemon (``anygarden``) to the latest version (#550).

    Reinstalls into the owned venv recorded in the install manifest. The
    running daemon keeps the old code until restarted — pass ``--restart``
    or run ``systemctl --user restart anygarden-machine`` afterwards.
    """
    result = run_update(target_version)
    if not result.ok:
        click.echo(f"Update failed: {result.error}", err=True)
        sys.exit(1)

    target = result.to_version or "latest"
    click.echo(f"Updated anygarden ({result.from_version} → {target}).")
    service = _service_name(_paths(data_dir))
    if restart:
        click.echo("Restarting service…")
        _restart_service(service)
    else:
        click.echo("Restart to run the new version:")
        click.echo(f"  systemctl --user restart {service}")


def _write_launcher_shim(shim_dir: Path) -> Path:
    """Write a launcher shim that execs the owned venv's console script.

    Mirrors the Hermes pattern: a tiny bash shim on PATH that unsets
    inherited PYTHONPATH/PYTHONHOME and execs the venv binary, so
    ``anygarden-machine`` resolves without activating the venv. #754 — the
    shim keeps that familiar name but runs the unified ``anygarden machine``
    command; the standalone ``anygarden-machine`` console script is gone.
    """
    shim_dir.mkdir(parents=True, exist_ok=True)
    shim_path = shim_dir / SERVICE_NAME
    console_script = Path(sys.executable).parent / "anygarden"
    shim_path.write_text(
        "#!/usr/bin/env bash\n"
        "unset PYTHONPATH\n"
        "unset PYTHONHOME\n"
        f'exec "{console_script}" machine "$@"\n'
    )
    shim_path.chmod(0o755)
    return shim_path


@main.command("bootstrap")
def bootstrap() -> None:
    """Record this venv as the self-owned install (#550).

    Writes the install manifest, a launcher shim on PATH, and the systemd
    unit. Intended to run from inside the dedicated venv created by
    ``scripts/install.sh`` (which owns venv creation). Together these make
    ``anygarden machine update`` deterministic.
    """
    manifest = install_manifest.InstallManifest(
        method="venv-pip",
        package=install_manifest.PACKAGE_NAME,
        python=sys.executable,
    )
    install_manifest.write(manifest)
    shim = _write_launcher_shim(Path.home() / ".local" / "bin")
    unit = _write_systemd_unit()

    click.echo("Bootstrapped self-owned install:")
    click.echo(f"  manifest: {install_manifest.MANIFEST_PATH}")
    click.echo(f"  shim:     {shim}")
    click.echo(f"  unit:     {unit}")
    click.echo("Enable and start with:")
    click.echo("  systemctl --user daemon-reload")
    click.echo("  systemctl --user enable --now anygarden-machine")


if __name__ == "__main__":
    main()
