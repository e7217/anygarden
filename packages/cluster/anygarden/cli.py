"""Click CLI for the anygarden-server."""

from __future__ import annotations

import secrets
import sys
from pathlib import Path
from typing import Any

import click


@click.group(invoke_without_command=True)
@click.option("--host", default=None, help="Bind address (default: 127.0.0.1)")
@click.option("--port", default=None, type=int, help="Bind port (default: 8000)")
@click.option("--db", "db_url", default=None, help="Database URL override")
@click.option(
    "--config",
    "config_path",
    default=None,
    type=click.Path(exists=True, dir_okay=False),
    help="ANYGARDEN_* .env file path",
)
@click.option(
    "--log-level",
    default=None,
    help="Log level (default: INFO; DEBUG, INFO, WARNING, ERROR)",
)
@click.pass_context
def main(
    ctx: click.Context,
    host: str | None,
    port: int | None,
    db_url: str | None,
    config_path: str | None,
    log_level: str | None,
) -> None:
    """Anygarden — lightweight multi-agent chat server."""
    ctx.ensure_object(dict)
    ctx.obj["host"] = host
    ctx.obj["port"] = port
    ctx.obj["db_url"] = db_url
    ctx.obj["log_level"] = log_level
    ctx.obj["config_path"] = config_path

    # Default action: start the server
    if ctx.invoked_subcommand is None:
        _run_server(host, port, db_url, log_level, config_path)


@main.command()
@click.pass_context
def init(ctx: click.Context) -> None:
    """Initialize the ~/.anygarden/ directory and generate config."""
    anygarden_dir = Path.home() / ".anygarden"
    anygarden_dir.mkdir(parents=True, exist_ok=True)

    config_file = anygarden_dir / "config.env"
    if not config_file.exists():
        jwt_secret = secrets.token_urlsafe(64)
        config_file.write_text(
            f"ANYGARDEN_JWT_SECRET={jwt_secret}\n"
            f"ANYGARDEN_DB_URL=sqlite+aiosqlite:///{anygarden_dir / 'anygarden.db'}\n"
            f"ANYGARDEN_LOG_LEVEL=INFO\n"
        )
        click.echo(f"Created config at {config_file}")
    else:
        click.echo(f"Config already exists at {config_file}")

    click.echo("Initialization complete.")


@main.command()
@click.pass_context
def migrate(ctx: click.Context) -> None:
    """Run Alembic migrations to upgrade the database schema.

    This is the operator's only manual recovery path when the server
    refuses to boot on a schema mismatch, so it has to work from an
    installed package in an arbitrary working directory, and it has to
    target the same database the server would open (#647).
    """
    from alembic import command as alembic_command
    from alembic.config import Config as AlembicConfig
    from sqlalchemy.engine import make_url

    # Go through Settings rather than re-deriving a default, so --config,
    # ~/.anygarden/config.env and ANYGARDEN_DB_URL are all honoured. The
    # previous code read only --db and otherwise hardcoded
    # ~/.anygarden/anygarden.db, silently ignoring the other two.
    config = _load_server_settings(
        None, None, ctx.obj.get("db_url"), None, ctx.obj.get("config_path")
    )

    alembic_cfg = AlembicConfig()
    # Resolve the script location relative to this package, matching
    # app.py's _alembic_action. The previous relative path only resolved
    # when the CWD happened to be the source tree, so an installed
    # anygarden failed with "Path doesn't exist: anygarden/db/migrations".
    script_location = Path(__file__).parent / "db" / "migrations"
    alembic_cfg.set_main_option("script_location", str(script_location))
    alembic_cfg.set_main_option("sqlalchemy.url", config.db_url)

    alembic_command.upgrade(alembic_cfg, "head")
    # Name the target: the bug this replaces was invisible precisely
    # because "Migrations applied." never said what they were applied to.
    click.echo(
        f"Migrations applied to {make_url(config.db_url).render_as_string(hide_password=True)}"
    )


def _apply_runtime_env(
    host: str, port: int, db_url: str | None, log_level: str
) -> None:
    """Reflect CLI-supplied runtime knobs into ``ANYGARDEN_*`` env vars.

    AnygardenSettings reads from the process environment, so any CLI flag that
    should be visible to the app factory has to be promoted before
    ``uvicorn.run`` imports ``anygarden.app``.

    ``--db`` is authoritative over any pre-existing ``ANYGARDEN_DB_URL`` because
    the flag is an explicit override. ``--host`` and ``--port`` are *not*
    authoritative: they describe where uvicorn binds, which is not always
    the same as the address agents should dial back (docker port mapping,
    reverse proxies, k8s services). When the operator has already pointed
    ``ANYGARDEN_HOST`` / ``ANYGARDEN_PORT`` at a dial-back address, we must leave
    it alone — otherwise a perfectly valid ``--host 0.0.0.0`` deployment
    silently rewrites its public hostname to ``0.0.0.0`` and ends up
    unreachable.

    An empty string is treated as unset. Docker compose, ``export FOO=``,
    and most CI shells spell "not meaningfully configured" as ``FOO=""``,
    and in particular pydantic refuses to parse ``""`` as an int so
    leaving ``ANYGARDEN_PORT=""`` in place would crash the server on boot.
    """
    import os

    if db_url:
        os.environ["ANYGARDEN_DB_URL"] = db_url
    if not os.environ.get("ANYGARDEN_LOG_LEVEL"):
        os.environ["ANYGARDEN_LOG_LEVEL"] = log_level
    if not os.environ.get("ANYGARDEN_HOST"):
        os.environ["ANYGARDEN_HOST"] = host
    if not os.environ.get("ANYGARDEN_PORT"):
        os.environ["ANYGARDEN_PORT"] = str(port)


def _load_server_settings(
    host: str | None,
    port: int | None,
    db_url: str | None,
    log_level: str | None,
    config_path: str | None,
):
    """Load the .env config and apply explicitly supplied CLI overrides."""
    from anygarden.config import AnygardenSettings

    resolved_config = Path(config_path) if config_path else None
    default_config = Path.home() / ".anygarden" / "config.env"
    if resolved_config is None and default_config.is_file():
        resolved_config = default_config
    if resolved_config is not None:
        config = AnygardenSettings(  # type: ignore[call-arg]
            _env_file=str(resolved_config)
        )
    else:
        config = AnygardenSettings()
    if host is not None:
        config.host = host
    if port is not None:
        config.port = port
    if db_url is not None:
        config.db_url = db_url
    if log_level is not None:
        config.log_level = log_level
    return config


def _run_server(
    host: str | None,
    port: int | None,
    db_url: str | None,
    log_level: str | None,
    config_path: str | None,
) -> None:
    """Start uvicorn with the configured settings."""
    import uvicorn

    from anygarden.app import create_app

    config = _load_server_settings(host, port, db_url, log_level, config_path)
    _apply_runtime_env(config.host, config.port, config.db_url, config.log_level)

    uvicorn.run(
        create_app(config),
        host=config.host,
        port=config.port,
        log_level=config.log_level.lower(),
        # Issue #190 — codex agents can legitimately hold a turn for
        # 5+ minutes while the SDK waits on tool chains. uvicorn's
        # default ``ws_ping_interval=20, ws_ping_timeout=20`` closes
        # the connection mid-turn from the server side, so the
        # agent's post-turn ``send`` hits a dead socket and the
        # answer is silently lost. These values need to match the
        # client-side keepalive extension in
        # ``anygarden.agent.client.ChatClient._room_loop``.
        ws_ping_interval=60,
        ws_ping_timeout=600,
    )


# ---------------------------------------------------------------------------
# #396 — unified ``anygarden`` dispatcher.
#
# A thin click group that routes ``anygarden <server|machine|agent|client>``
# to the matching component CLI. The heavy component packages are optional
# extras (``anygarden[server]`` / ``[machine]`` / ``[agent]``); each
# subcommand imports its target lazily so the bare ``anygarden`` core stays
# light and a missing extra surfaces an actionable install hint instead of a
# raw ImportError.
# ---------------------------------------------------------------------------


def _load_or_hint(extra: str, import_fn):
    """Import a component CLI callable, or exit with an install hint.

    ``import_fn`` is invoked inside a try/except so an absent optional extra
    (e.g. ``anygarden[machine]`` not installed) maps to a clean
    ``pip install`` instruction rather than a traceback.
    """
    try:
        return import_fn()
    except ImportError as exc:  # broken install
        raise SystemExit(
            f'"anygarden {extra}" could not load its dependencies. '
            'Reinstall with:\n\n    pip install --upgrade anygarden\n\n'
            f"(import failed: {exc})"
        )


_PASSTHROUGH = {
    "ignore_unknown_options": True,
    "allow_extra_args": True,
    "help_option_names": [],
}


@click.group(context_settings={"help_option_names": ["-h", "--help"]})
def dispatch() -> None:
    """anygarden — unified CLI for the server, machine, agent, and client."""


def _server_extra_installed() -> bool:
    """True when the server stack (FastAPI + uvicorn) is importable.

    The server CLI (``main``) lives in this module so it always imports, but
    it only works when the ``[server]`` extra is present. Probing with
    ``find_spec`` lets us emit the same install hint as the other
    subcommands instead of a raw ImportError deep inside ``_run_server``.
    """
    import importlib.util

    return all(
        importlib.util.find_spec(mod) is not None for mod in ("fastapi", "uvicorn")
    )


@dispatch.command(name="server", context_settings=_PASSTHROUGH, add_help_option=False)
@click.pass_context
def _server(ctx: click.Context) -> None:
    """Run the chat server."""
    if not _server_extra_installed():
        raise SystemExit(
            '"anygarden server" could not load its dependencies. '
            'Reinstall with:\n\n    pip install --upgrade anygarden\n'
        )
    # ``main`` lives in this same module; FastAPI/uvicorn are imported lazily
    # inside ``_run_server`` / ``migrate``.
    main(args=ctx.args, prog_name="anygarden server", standalone_mode=True)


@dispatch.command(name="machine", context_settings=_PASSTHROUGH, add_help_option=False)
@click.pass_context
def _machine(ctx: click.Context) -> None:
    """Run the machine daemon (requires ``anygarden[machine]``)."""
    machine_main = _load_or_hint(
        "machine",
        lambda: __import__("anygarden.machine.cli", fromlist=["main"]).main,
    )
    machine_main(args=ctx.args, prog_name="anygarden machine", standalone_mode=True)


@dispatch.command(name="agent", context_settings=_PASSTHROUGH, add_help_option=False)
@click.pass_context
def _agent(ctx: click.Context) -> None:
    """Run an agent (requires ``anygarden[agent]``)."""
    agent_main = _load_or_hint(
        "agent",
        lambda: __import__("anygarden.agent.cli", fromlist=["agent_main"]).agent_main,
    )
    agent_main(args=ctx.args, prog_name="anygarden agent", standalone_mode=True)


@dispatch.command(name="client", context_settings=_PASSTHROUGH, add_help_option=False)
@click.pass_context
def _client(ctx: click.Context) -> None:
    """Run the interactive client (requires ``anygarden[agent]``)."""
    client_main = _load_or_hint(
        "agent",
        lambda: __import__("anygarden.agent.cli", fromlist=["client_main"]).client_main,
    )
    client_main(args=ctx.args, prog_name="anygarden client", standalone_mode=True)


def deprecated_server_main() -> None:
    """Entry point for the legacy ``anygarden-server`` script (#396).

    Kept for one release so existing systemd units / docs keep working.
    Emits a deprecation notice to stderr, then delegates to the server CLI.
    Routing through ``anygarden server`` does NOT hit this path, so the
    warning only appears for the old command.
    """
    import sys

    print(
        "warning: 'anygarden-server' is deprecated; use 'anygarden server' instead.",
        file=sys.stderr,
    )
    main()


if __name__ == "__main__":
    main()


class _NodeExitError(click.ClickException):
    """Node start/shutdown failure whose report cannot change the exit status.

    On a full disk the error message itself may not be writable, and bytes
    left in the stream buffers would make the interpreter's final flush fail
    (exit 120). Reporting is best effort and the streams are settled so the
    process exits with this exception's status (NODE-10).
    """

    def show(self, file: Any = None) -> None:
        from anygarden.observability.logging import settle_standard_streams

        try:
            super().show(file)
        except OSError:
            pass
        settle_standard_streams()


_LOOPBACK_OR_ANY = {"127.0.0.1", "0.0.0.0", "::", "::1", "localhost", ""}


def _browser_url(host: str, port: int) -> str:
    """Where a person on this computer opens the UI for a bind address."""
    if host in _LOOPBACK_OR_ANY:
        host = "localhost"
    elif ":" in host:
        host = f"[{host}]"
    return f"http://{host}:{port}"


@dispatch.command(name="start")
@click.option(
    "--data-dir",
    type=click.Path(file_okay=False, path_type=Path),
    default=lambda: Path.home() / ".anygarden",
    show_default="~/.anygarden",
)
@click.option("--host", default=None)
@click.option("--port", type=click.IntRange(1, 65535), default=None)
@click.option(
    "--config",
    "config_path",
    type=click.Path(exists=True, dir_okay=False),
    default=None,
)
@click.option("--workers", type=click.IntRange(1), default=1, show_default=True)
@click.option(
    "--reload",
    is_flag=True,
    help="Not supported in integrated mode (fails explicitly).",
)
@click.option(
    "--peer-port",
    type=click.IntRange(1, 65535),
    default=None,
    help=(
        "Opt-in mTLS federation listener port. Creates peer credentials in "
        "<data-dir>/peer on first run; never replaces an existing pair"
    ),
)
@click.option(
    "--peer-host",
    default=None,
    help="Federation listener bind address (default: 0.0.0.0 when --peer-port is given)",
)
@click.option(
    "--no-join",
    is_flag=True,
    help="On a new node, do not look for a server on this network to join",
)
@click.option(
    "--peer-public-url",
    default=None,
    help=(
        "https://host:port peers use to reach the federation listener; "
        "prefills connection cards and invite codes"
    ),
)
def start_node(
    data_dir: Path,
    host: str | None,
    port: int | None,
    config_path: str | None,
    workers: int,
    reload: bool,
    peer_port: int | None,
    peer_host: str | None,
    no_join: bool,
    peer_public_url: str | None,
) -> None:
    """Run the API and owned local execution together, in the foreground."""
    import os

    # #927 — a web update re-executes the node with what it was launched with,
    # not with the runtime variables applied below.
    launch_env = dict(os.environ)

    if workers != 1 or os.environ.get("WEB_CONCURRENCY", "1") not in ("", "1"):
        raise click.ClickException(
            "Integrated mode supports exactly one worker; use --workers 1"
        )
    if reload:
        raise click.ClickException(
            "--reload is unsupported in integrated mode; stop then start the node"
        )
    if not _server_extra_installed():
        raise click.ClickException(
            "Reinstall the node with: pip install --upgrade anygarden"
        )
    try:
        import anygarden.agent.cli  # noqa: F401 — needs the [agent] extra's dependencies
        import uvicorn
        from anygarden.app import create_app
        from anygarden.config import AnygardenSettings
    except ImportError as exc:
        raise click.ClickException(
            "Reinstall the node with: pip install --upgrade anygarden"
        ) from exc
    data_dir = data_dir.absolute()
    if data_dir.is_symlink():
        raise click.ClickException("Node data directory must not be a symlink")
    config_file = config_path or str(data_dir / "config.env")
    config = AnygardenSettings(_env_file=config_file)
    if "db_url" not in config.model_fields_set:
        config.db_url = f"sqlite+aiosqlite:///{data_dir / 'anygarden.db'}"
    if "room_files_dir" not in config.model_fields_set:
        config.room_files_dir = data_dir / "room_files"
    if "artifact_files_dir" not in config.model_fields_set:
        config.artifact_files_dir = data_dir / "artifact_files"
    if "transfer_spool_dir" not in config.model_fields_set:
        config.transfer_spool_dir = data_dir / "transfer_spool"
    config.local_node_data_dir = data_dir
    if peer_public_url is not None:
        from anygarden.federation.endpoint import split_peer_url

        try:
            split_peer_url(peer_public_url)
        except ValueError:
            raise click.ClickException(
                "--peer-public-url must be a bare https://host[:port] URL"
            ) from None
        config.peer_public_url = peer_public_url
    if peer_port is not None:
        from datetime import UTC, datetime

        from anygarden.federation.certificates import (
            EXPIRY_WARNING,
            certificate_expires_at,
        )
        from anygarden.federation.credentials_setup import (
            CredentialSetupError,
            CredentialsExpired,
            ensure_peer_credentials,
            locate_credentials,
            peer_directory,
        )

        try:
            identity, created = ensure_peer_credentials(data_dir, config)
        except CredentialsExpired as exc:
            # #842: an expired certificate turns federation off, not the node.
            click.echo(f"WARNING: {exc}", err=True)
            click.echo(
                "WARNING: starting without the federation listener; shared "
                "channels and delegation stay unavailable until renewal",
                err=True,
            )
        except CredentialSetupError as exc:
            raise click.ClickException(str(exc)) from exc
        else:
            if created:
                click.echo(
                    "Created new peer credentials for this node (root valid 10 "
                    "years; the TLS leaf renews itself)"
                )
            click.echo(f"Federation node ID: {identity.node_id}")
            click.echo(f"Pinned fingerprint (SHA-256): {identity.fingerprint}")
            files = locate_credentials(peer_directory(data_dir, config))
            left = certificate_expires_at(files.anchor_path.read_text()) - datetime.now(
                UTC
            )
            if left <= EXPIRY_WARNING:
                click.echo(
                    f"WARNING: the peer certificate expires in {left.days} days; renew "
                    "it with `anygarden federation init-credentials --force "
                    f"--data-dir {data_dir}` (peers must re-pin the new fingerprint)",
                    err=True,
                )
            config.peer_listen_port = peer_port
            config.peer_listen_host = peer_host or "0.0.0.0"
    if host is not None:
        config.host = host
    elif "host" not in config.model_fields_set:
        # #1083 — another computer on the network can find and join this
        # node without extra options. Signing in is still required.
        config.host = "0.0.0.0"
    if port is not None:
        config.port = port
    if config.db_url == f"sqlite+aiosqlite:///{data_dir / 'anygarden.db'}":
        # #1083 — a brand-new node may join a server found on this network.
        from anygarden.node.join import first_run

        first_run(data_dir, interactive=not no_join and sys.stdin.isatty())
    _apply_runtime_env(config.host, config.port, config.db_url, config.log_level)
    app = create_app(config)
    browser_url = _browser_url(config.host, config.port)
    from anygarden.machine_pairing.advertiser import advertise_addresses

    lan_urls = [f"http://{ip}:{config.port}" for ip in advertise_addresses(config.host)]

    class _NodeServer(uvicorn.Server):
        async def startup(self, sockets=None) -> None:
            await super().startup(sockets=sockets)
            # #902 — right under uvicorn's "running on" line, so a new user
            # sees where to go instead of a bind address and JSON logs.
            if self.started:
                click.echo(f"Open {browser_url} in your browser.")
                if lan_urls:
                    click.echo(f"Other computers on this network: {', '.join(lan_urls)}")

    server = _NodeServer(
        uvicorn.Config(
            app,
            host=config.host,
            port=config.port,
            workers=1,
            log_level=config.log_level.lower(),
            ws_ping_interval=60,
            ws_ping_timeout=600,
        )
    )

    def request_shutdown() -> None:
        server.should_exit = True

    app.state.node_shutdown_callback = request_shutdown
    click.echo(f"Starting AnyGarden node in {data_dir}")
    try:
        server.run()
    except KeyboardInterrupt:
        # Uvicorn's capture_signals() restores the previous SIGINT handler
        # and re-raises the captured signal AFTER graceful shutdown, so a
        # clean Ctrl-C reaches this frame as KeyboardInterrupt once the
        # lifespan already confirmed cleanup. Swallowing it here is safe:
        # the checks below still fail the command when cleanup was NOT
        # confirmed, and letting it escape would print "Aborted!" and exit
        # 1, which a supervising process misreads as a crash to restart.
        pass
    if not server.started:
        raise _NodeExitError("Node did not start; see the startup error above")
    # Uvicorn logs lifespan failures instead of propagating them to run().
    # A started server is not evidence that its owned children stopped safely.
    if not getattr(app.state, "node_shutdown_complete", False):
        raise _NodeExitError(
            "Node shutdown failed; cleanup was not confirmed and recovery is required"
        )
    if getattr(app.state.local_execution, "failed", False):
        raise _NodeExitError("Local execution failed; see the server error above")
    # Shutdown succeeded: make sure a full disk cannot turn exit 0 into 120.
    from anygarden.observability.logging import settle_standard_streams

    settle_standard_streams()
    if getattr(app.state, "node_restart_requested", False):
        _reexec_node(launch_env)


def _reexec_node(env: dict[str, str]) -> None:
    """Replace this process with the newly installed node (#927).

    Runs only after a confirmed clean shutdown, so the ownership lock, ports
    and database are free; the PID and terminal stay the same.
    """
    import os
    import sys

    from anygarden.node.self_update import reexec_command

    command = reexec_command()
    try:
        click.echo("AnyGarden node updated; restarting on the new version")
        # Buffered output would be lost when the process image is replaced.
        sys.stdout.flush()
        sys.stderr.flush()
    except OSError:
        pass
    try:
        os.execve(command[0], command, env)
    except OSError as exc:
        raise _NodeExitError(
            f"Node update installed but the restart failed ({exc}); run "
            "`anygarden start` again"
        ) from exc


@dispatch.command(name="stop")
@click.option(
    "--data-dir",
    type=click.Path(file_okay=False, path_type=Path),
    default=lambda: Path.home() / ".anygarden",
    show_default="~/.anygarden",
)
@click.option(
    "--timeout", type=click.FloatRange(min=0.1), default=30.0, show_default=True
)
def stop_local_node(data_dir: Path, timeout: float) -> None:
    """Gracefully stop the current owner of this data directory."""
    from anygarden.node.ownership import NodeOwnershipError, stop_node

    try:
        stop_node(data_dir, timeout=timeout)
    except (NodeOwnershipError, OSError) as exc:
        raise click.ClickException(str(exc)) from exc
    click.echo("AnyGarden node stopped; local process cleanup confirmed")


# #1081 — approve LAN machine pairing from a terminal (HTTP client only).
from anygarden.pairing_cli import pairing_group  # noqa: E402

dispatch.add_command(pairing_group)


@dispatch.group(name="federation")
def federation_group() -> None:
    """Federation (peer) setup for an integrated node."""


@federation_group.command(name="init-credentials")
@click.option(
    "--data-dir",
    type=click.Path(file_okay=False, path_type=Path),
    default=lambda: Path.home() / ".anygarden",
    show_default="~/.anygarden",
)
@click.option(
    "--config",
    "config_path",
    type=click.Path(exists=True, dir_okay=False),
    default=None,
    help="ANYGARDEN_* .env file (honours ANYGARDEN_PEER_CREDENTIALS_DIR)",
)
@click.option(
    "--node-id",
    default=None,
    help="Node UUID (default: existing certificate, then node-identity.json, else new)",
)
@click.option(
    "--force",
    is_flag=True,
    help=(
        "Replace existing credentials with a new root (peers must re-pin); a "
        "legacy pair is kept as *.legacy"
    ),
)
def federation_init_credentials(
    data_dir: Path, config_path: str | None, node_id: str | None, force: bool
) -> None:
    """Create the node root and TLS leaf `start --peer-port` loads (#843)."""
    import os
    import tempfile
    from uuid import UUID

    from anygarden.config import AnygardenSettings
    from anygarden.federation.certificates import (
        LEAF,
        ROOT_CERT,
        ROOT_KEY,
        inspect_certificate,
    )
    from anygarden.federation.credentials_setup import (
        CredentialSetupError,
        create_root_layout,
        local_node_id,
        peer_directory,
    )
    from anygarden.federation.errors import PeerError

    data_dir = data_dir.absolute()
    if data_dir.is_symlink():
        raise click.ClickException("Node data directory must not be a symlink")
    config = AnygardenSettings(_env_file=config_path or str(data_dir / "config.env"))
    try:
        peer_dir = peer_directory(data_dir, config)
    except CredentialSetupError as exc:
        raise click.ClickException(str(exc)) from exc
    legacy_files = [peer_dir / "peer-cert.pem", peer_dir / "peer-key.pem"]
    root_cert = peer_dir / ROOT_CERT
    existing = [
        p
        for p in (root_cert, peer_dir / ROOT_KEY, peer_dir / LEAF, *legacy_files)
        if p.exists() or p.is_symlink()
    ]
    if existing and not force:
        raise click.ClickException(
            f"Peer credentials already exist under {peer_dir}; refusing to overwrite. "
            "Pass --force to replace them (peers must re-pin the new fingerprint)."
        )

    if node_id is None and force:
        # Keep the node identity across a forced replacement, read without the
        # validity window so an expired pin still names the node (#842).
        for pinned in (root_cert, legacy_files[0]):
            try:
                node_id = inspect_certificate(
                    pinned.read_text(), check_validity=False
                ).node_id
                break
            except (PeerError, OSError, UnicodeError):
                continue
    if node_id is None:
        try:
            node_id = local_node_id(data_dir)
        except CredentialSetupError as exc:
            raise click.ClickException(f"{exc}; pass --node-id") from exc
    if node_id is None:
        from uuid import uuid4

        node_id = str(uuid4())
    try:
        node_id = str(UUID(node_id))
    except ValueError as exc:
        raise click.ClickException(f"--node-id must be a UUID: {node_id!r}") from exc

    try:
        if not existing:
            create_root_layout(peer_dir, node_id)
        else:
            # Generate beside the old credentials, then swap in, so a failed
            # generation never leaves the node with none or half of a set.
            staging = Path(tempfile.mkdtemp(prefix=".init-", dir=peer_dir))
            try:
                create_root_layout(staging, node_id)
                for name in (ROOT_KEY, ROOT_CERT, LEAF):
                    os.replace(staging / name, peer_dir / name)
            finally:
                for leftover in staging.iterdir():
                    leftover.unlink()
                staging.rmdir()
            # #843: a legacy pair is kept aside, never deleted.
            for legacy in legacy_files:
                if legacy.exists():
                    os.replace(legacy, legacy.with_name(legacy.name + ".legacy"))
    except PeerError as exc:
        raise click.ClickException(
            f"Cannot create peer credentials: {exc.code}"
        ) from exc

    identity = inspect_certificate(root_cert.read_text())
    click.echo(f"Wrote node root: {root_cert} (key {peer_dir / ROOT_KEY}, mode 0600)")
    click.echo(f"Wrote TLS leaf: {peer_dir / LEAF} (renewed automatically)")
    click.echo(f"Node ID: {identity.node_id}")
    click.echo(f"Root fingerprint (SHA-256): {identity.fingerprint}")
    click.echo(
        "Peers pin the root: share the node ID and this fingerprint out of band; "
        "never share the keys. The root is valid for 10 years; the node renews its "
        "TLS leaf itself."
    )
    if existing:
        click.echo(
            "The root changed: every peer must re-pin this node's new connection card."
        )
