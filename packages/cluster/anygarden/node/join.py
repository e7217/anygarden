"""Join a server found on the LAN as one of its machines (#1083).

On the first interactive ``anygarden start`` of a new node, if a server
answers on this network, the person chooses between joining it and running
a separate server. Joining pairs over the LAN (#1081) and saves the
connection where machine links (#848) live, so the node starts it like any
other link; the node keeps its own server and can leave later.
"""

from __future__ import annotations

import asyncio
import secrets
import socket
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import click

from anygarden.machine import pairing_crypto as pc
from anygarden.machine.config import MachinePaths
from anygarden.machine.discovery import DiscoveredServer, discover
from anygarden.machine.pairing_client import (
    PairingClientError,
    PairingResult,
    PairingSession,
    run_pairing,
    save_paired_connection,
)
from anygarden.machine.safefs import secure_chmod
from anygarden.node import role as node_role
from anygarden.node.machine_links import LINKS_DIRNAME

DB_FILENAME = "anygarden.db"


def is_new_node(data_dir: Path) -> bool:
    """No database and no machine links yet: nothing would be left behind."""
    return not (data_dir / DB_FILENAME).exists() and not (data_dir / LINKS_DIRNAME).exists()


def save_link(data_dir: Path, result: PairingResult, base_url: str, name: str) -> Path:
    root = data_dir / LINKS_DIRNAME
    root.mkdir(parents=True, exist_ok=True)
    secure_chmod(root, 0o700)
    paths = MachinePaths.for_data_dir(root / result.machine_id)
    save_paired_connection(result, base_url, name, paths)
    return paths.config


def _show_code(session: PairingSession) -> None:
    server = session.server_name or session.base_url
    click.echo(f"\nConnection request sent to {server}.")
    click.echo(f"Approve this computer in {server}'s web UI (Admin > Machines).")
    click.echo(f"Code shown there for this computer: {pc.format_code(session.code)}")
    click.echo("Waiting for approval... (Ctrl+C cancels and exits)")


def _choose(found: list[DiscoveredServer]) -> DiscoveredServer | None:
    """The server to join, or ``None`` for a separate server here."""
    if not found:
        click.echo("No server found nearby; starting a new server on this computer.")
        return None
    if len(found) == 1:
        only = found[0]
        click.echo(f"\nFound an anygarden server on this network: {only.name} ({only.address}:{only.port})")
        click.echo("  1. Join it and run its agents on this computer")
        click.echo("  2. Start a separate server on this computer")
        choice = click.prompt("Choice", type=click.Choice(["1", "2"]), default="1")
        return only if choice == "1" else None
    click.echo("\nFound anygarden servers on this network:")
    for index, server in enumerate(found, 1):
        click.echo(f"  {index}. Join {server.name} ({server.address}:{server.port})")
    new = len(found) + 1
    click.echo(f"  {new}. Start a separate server on this computer")
    choice = click.prompt("Choice", type=click.IntRange(1, new), default=1)
    return None if choice == new else found[choice - 1]


def first_run(
    data_dir: Path,
    *,
    interactive: bool,
    find: Callable[[], Awaitable[list[DiscoveredServer]]] = discover,
    poll_seconds: float = 2.0,
) -> node_role.NodeRole | None:
    """Ask a new node whether to join a nearby server; return the role decided.

    Returns ``None`` when nothing was asked (not a new node, or no terminal),
    so a later interactive start of a still-new node can ask.
    """
    existing = node_role.load(data_dir)
    if existing is not None:
        return existing
    if not is_new_node(data_dir):
        decided = node_role.NodeRole("server")
        node_role.save(data_dir, decided)
        return decided
    if not interactive:
        return None
    click.echo("Looking for anygarden servers on this network...")
    server = _choose(asyncio.run(find()))
    if server is None:
        decided = node_role.NodeRole("server")
        node_role.save(data_dir, decided)
        return decided
    name = socket.gethostname()
    try:
        result = asyncio.run(
            run_pairing(
                server.base_url,
                name=name,
                hostname=name,
                on_code=_show_code,
                poll_seconds=poll_seconds,
            )
        )
    except PairingClientError as exc:
        raise click.ClickException(str(exc)) from exc
    except KeyboardInterrupt:
        raise click.ClickException("Cancelled. Nothing was saved.") from None
    save_link(data_dir, result, server.base_url, name)
    decided = node_role.NodeRole(
        "joined", server_name=result.server_name or server.name, server_url=server.base_url
    )
    node_role.save(data_dir, decided)
    click.echo(f"Approved. This computer now runs agents for {decided.server_name}.")
    return decided


# ── joining from a running node's web UI ─────────────────────────────


@dataclass
class JoinJob:
    id: str
    base_url: str
    status: str = "starting"  # starting | waiting | approved | failed | cancelled
    code: str = ""
    server_name: str = ""
    error: str | None = None
    link: dict | None = None
    task: asyncio.Task | None = field(default=None, repr=False)

    def describe(self) -> dict:
        return {
            "id": self.id,
            "base_url": self.base_url,
            "status": self.status,
            "code": self.code,
            "server_name": self.server_name,
            "error": self.error,
            "link": self.link,
        }


class JoinJobs:
    """At most one join at a time; the pairing waits in the background."""

    def __init__(
        self,
        manager: Any,
        *,
        pairing: Callable[..., Awaitable[PairingResult]] = run_pairing,
        hostname: Callable[[], str] = socket.gethostname,
    ) -> None:
        self._manager = manager
        self._pairing = pairing
        self._hostname = hostname
        self._jobs: dict[str, JoinJob] = {}

    def active(self) -> JoinJob | None:
        return next(
            (j for j in self._jobs.values() if j.status in ("starting", "waiting")), None
        )

    def start(self, base_url: str) -> JoinJob:
        if self.active() is not None:
            raise RuntimeError("A join is already waiting for approval")
        job = JoinJob(id=secrets.token_urlsafe(8), base_url=base_url.rstrip("/"))
        self._jobs = {job.id: job}  # keep only the latest finished job around
        job.task = asyncio.create_task(self._run(job), name=f"node-join-{job.id}")
        return job

    def get(self, job_id: str) -> JoinJob | None:
        return self._jobs.get(job_id)

    async def cancel(self, job_id: str) -> None:
        job = self._jobs.get(job_id)
        if job is None or job.task is None or job.task.done():
            return
        job.task.cancel()
        await asyncio.gather(job.task, return_exceptions=True)

    async def close(self) -> None:
        for job_id in list(self._jobs):
            await self.cancel(job_id)

    async def _run(self, job: JoinJob) -> None:
        from anygarden.node.machine_links import MachineLinkError

        def on_code(session: PairingSession) -> None:
            job.code = session.code
            job.server_name = session.server_name
            job.status = "waiting"

        name = self._hostname()
        try:
            result = await self._pairing(
                job.base_url, name=name, hostname=name, on_code=on_code
            )
            job.server_name = result.server_name or job.server_name
            job.link = await self._manager.add_paired(
                result.machine_id, name, job.base_url, result.token
            )
            job.status = "approved"
        except asyncio.CancelledError:
            job.status = "cancelled"
            raise
        except (PairingClientError, MachineLinkError) as exc:
            job.status, job.error = "failed", str(exc)
        except Exception as exc:  # noqa: BLE001 — shown to the admin
            job.status, job.error = "failed", f"Joining failed: {exc}"
