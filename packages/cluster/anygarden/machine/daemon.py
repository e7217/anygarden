"""WebSocket daemon: main loop, frame dispatch, and declarative reconciliation."""

from __future__ import annotations

import asyncio
import json
import os
import time
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlparse, urlunparse
from uuid import uuid4

import structlog
import websockets
from websockets.asyncio.client import connect

from anygarden.machine import __version__, managed_workspace
from anygarden.machine import instructions as disk_instructions
from anygarden.machine import workspace_transfer
from anygarden.machine.campaign_eval import CampaignEvalRunner, EvalJob
from anygarden.machine.config import save_token
from anygarden.machine.crash_budget import CrashBudget
from anygarden.machine.detector import detect_engines
from anygarden.machine.engines.managed import ensure_managed_pi
from anygarden.machine.engines.registry import get_lifecycle
from anygarden.machine.engines.updater import run_engine_update
from anygarden.machine.manifest_store import ManifestStore
from anygarden.machine.protocol.frames import (
    AgentActual,
    AgentInstructionsAckFrame,
    AgentInstructionsRequestFrame,
    AgentInstructionsResultFrame,
    AgentInstructionsUpdateFrame,
    AgentMemorySharedFileDeleteFrame,
    AgentMemorySharedFileWriteFrame,
    AgentMemoryUpdateAckFrame,
    AgentRoomMemorySnapshotFrame,
    CampaignEvalAckFrame,
    CampaignEvalRequestFrame,
    EngineCheckResultFrame,
    EnginesReportFrame,
    EngineUpdateResultFrame,
    ManagedWorkspaceRequestFrame,
    ManagedWorkspaceResultFrame,
    RegisterFrame,
    ReportActualStateFrame,
    RequestReplacementFrame,
    SelfUpdateResultFrame,
    SyncDesiredStateFrame,
    TokenRequestFrame,
    WorkspaceAttachReceiptFrame,
    WorkspaceRevokeReceiptFrame,
    WorkspaceTransferRequestFrame,
    WorkspaceTransferResultFrame,
    parse_server_frame,
)
from anygarden.machine.safefs import safe_write_text, secure_chmod
from anygarden.machine.spawner import Spawner, SpawnManifest
from anygarden.machine.sysinfo import collect_system_info
from anygarden.machine.updater import run_update
from anygarden.machine.workspace_import import work_dir_name
from anygarden.machine.workspace_registry import WorkspaceRegistry
from anygarden.machine.workspace_signing import WorkspaceReceiptSigner

log = structlog.get_logger()

REPORT_INTERVAL = 30  # seconds between report_actual_state sends
RECONNECT_BASE = 1  # initial backoff in seconds
RECONNECT_MAX = 60  # max backoff in seconds
TOKEN_REQUEST_TIMEOUT = 30  # seconds to wait for a token_grant
# Safety-net for leaked ``_transitional_states`` entries: if a
# starting/stopping annotation sticks around longer than this without
# either a running-process match or a stop callback, drop it on the
# next report so the server isn't stuck seeing a phantom transition
# forever. The window is generous because normal spawns can legitimately
# take tens of seconds (engine boot, first tool load).
TRANSITIONAL_LEAK_GRACE = 60.0

# Issue #290 — outbox artifact constraints. The cap leaves headroom
# under the 1 MiB WebSocket frame limit after base64 inflation
# (768 KiB raw → ~1024 KiB encoded plus envelope). MIME whitelist
# matches the server-side check; daemon enforcement is purely an
# optimisation (don't burn a frame on something the server will
# reject). text/* is broad on purpose — anything the existing
# RoomSharedFile flow accepts as text fits here too.
ARTIFACT_MAX_BYTES = 768 * 1024
ARTIFACT_ALLOWED_MIMES: frozenset[str] = frozenset(
    {
        # Images — the headline use case (codex screenshot story).
        "image/png",
        "image/jpeg",
        "image/gif",
        "image/webp",
        "image/svg+xml",
        # Text — symmetrical with the existing user→agent shared file
        # whitelist. Lets agents drop diagnostic logs / data dumps too.
        "text/plain",
        "text/markdown",
        "text/x-markdown",
        "text/csv",
        "text/yaml",
        "text/x-yaml",
        "application/json",
        "application/yaml",
        "application/x-yaml",
        "text/x-python",
        "application/xml",
        "text/xml",
        "text/html",
        # #854 — reports agents attach to a reply.
        "application/pdf",
    }
)


def _engine_capabilities(detection: Any) -> list[dict]:
    """Detected engines as the ``capabilities`` list register/report send."""
    return [
        {
            "engine": e.engine,
            "version": e.version,
            "path": e.path,
            # #715 — only engines that report a login status carry it.
            **({"auth": e.auth} if isinstance(e.auth, str) else {}),
        }
        for e in detection.engines
    ]


def _base_url_from_machine_url(machine_ws_url: str) -> str:
    """Trim the ``/ws/machines/<id>`` endpoint suffix off the daemon URL.

    The daemon is already connected to a server it can reach. Agents spawned
    on this host should target that same prefix — regardless of what the
    server thinks its own hostname/port is (which may be wrong under
    0.0.0.0 binds, reverse proxies, or container networking).

    Only the daemon endpoint suffix is stripped; any leading path segments
    (reverse-proxy mount like ``/anygarden``, API version like ``/api/v1``)
    are preserved so the SDK's ``{base}/ws/rooms/<id>`` composition still
    traverses the same proxy the daemon authenticated against.
    """
    if not machine_ws_url:
        return ""
    parsed = urlparse(machine_ws_url)
    if not parsed.scheme or not parsed.netloc:
        return ""

    path = parsed.path
    marker = "/ws/machines"
    idx = path.rfind(marker)
    if idx != -1:
        path = path[:idx]
    # ``urlunparse`` normalizes an empty path to "", which is what the SDK
    # expects so that it can safely append ``/ws/rooms/<id>``.
    return urlunparse((parsed.scheme, parsed.netloc, path, "", "", ""))


class MachineDaemon:
    """Machine daemon that connects to anygarden-server via WebSocket.

    Implements a **declarative desired-state protocol**: the server sends
    SyncDesiredStateFrame / SyncBatchFrame describing which agents should
    be running, and the daemon reconciles its actual state toward the
    desired state.  The daemon requests agent tokens on demand via
    TokenRequestFrame and handles local crash-restart with CrashBudget.
    """

    def __init__(
        self,
        server_url: str,
        machine_id: str,
        machine_token: str,
        labels: dict | None = None,
        token_path: Any = None,
        agent_dirs_root: Path | None = None,
        workspace_registry_path: Path | None = None,
        workspace_signing_key_path: Path | None = None,
        agent_environment: dict[str, str] | None = None,
        allow_self_update: bool = True,
    ) -> None:
        self.server_url = server_url
        # #848 — a node-managed link must not let the remote server reinstall
        # the shared package and stop the node's process.
        self.allow_self_update = allow_self_update
        # Read-only connection status for whoever hosts this daemon (#848).
        self.connection_state: Literal[
            "connecting", "connected", "disconnected", "auth_failed"
        ] = "connecting"
        self.last_error: str | None = None
        self.machine_id = machine_id
        self.machine_token = machine_token
        self.labels = labels or {}
        self._token_path = token_path
        self._draining = False
        self._spawn_tasks: set[asyncio.Task] = set()
        self._rescan_task: asyncio.Task | None = None
        self._spawn_failed_unconfirmed = False
        self._ws: Any = None
        # #550 — set when a self-update succeeds; the run loop returns
        # instead of reconnecting so the process exits and systemd
        # restarts it on the freshly-installed version.
        self._exit_requested: bool = False

        self._manifest_store = ManifestStore(agents_root=agent_dirs_root)
        self._workspace_registry = WorkspaceRegistry(workspace_registry_path)
        self._workspace_signer = WorkspaceReceiptSigner(workspace_signing_key_path)
        self._spawner = Spawner(
            on_stopped=self._on_agent_stopped,
            on_crashed=self._on_agent_crashed,
            agent_server_url=_base_url_from_machine_url(server_url),
            agent_dirs_root=agent_dirs_root,
            # #451 — share the daemon's ManifestStore so runtime.json
            # reads (re-adopt) and writes (spawn/cleanup) stay consistent
            # within one process.
            manifest_store=self._manifest_store,
            base_environment=agent_environment,
        )
        self._crash_budgets: dict[str, CrashBudget] = {}
        self._token_futures: dict[str, asyncio.Future[str]] = {}
        # Every token wait and reservation is owned by one unique spawn intent.
        # Generations alone cannot distinguish competing intents at the same
        # generation or protect a live process from an obsolete timeout.
        self._spawn_owners: dict[str, tuple[int, str]] = {}
        self._running_generations: dict[str, int] = {}
        # Per-agent serialization. Every mutation of
        # ``_running_generations`` or dispatch of a spawn task for a
        # given agent_id must happen while holding the matching lock,
        # so two concurrent ``_reconcile_agent`` calls cannot both
        # clear the generation check and dispatch duplicate spawns
        # (#183). Different agents get different locks — reconciliation
        # across agents stays parallel.
        self._agent_locks: dict[str, asyncio.Lock] = {}
        # Short-lived "starting"/"stopping" annotations (#219). Set at
        # spawn/kill dispatch, cleared by the ``_on_agent_stopped`` /
        # ``_on_agent_crashed`` callbacks or by the spawn coroutine's
        # cleanup step. ``_report_actual_state`` merges these with the
        # spawner's running list so admins see the transition instead
        # of a 30s-wide "running → stopped" jump. The value is the
        # unix-epoch seconds the annotation was set; stale entries
        # older than ``_TRANSITIONAL_LEAK_GRACE`` seconds are pruned on
        # each report as a safety net against missed callbacks.
        self._transitional_states: dict[str, str] = {}
        self._transitional_set_at: dict[str, float] = {}

        # Issue #237 — per-agent last-seen hash of ``memory/notes.md``.
        # Used by the report loop to cheaply detect mutation since the
        # last sync. Populated lazily on first read. Wiped when the
        # agent stops so a re-spawn performs a clean first-read.
        self._memory_last_hash: dict[tuple[str, str, int], str] = {}
        self._memory_pending: dict[tuple[str, str, int], dict] = {}
        self._memory_rejected: set[tuple[str, str, int]] = set()
        # #908 — disk instructions sent to the server and not acknowledged
        # yet: agent_id -> (digest, monotonic send time).
        self._instructions_pending: dict[str, tuple[str, float]] = {}
        self._instructions_too_large: set[str] = set()
        # #914 — in-flight HTTP work-file transfers.
        self._transfer_tasks: set[asyncio.Task] = set()
        self._transfer_client_factory = _transfer_client
        # #930 — campaign evaluations: one job at a time per machine, run
        # with an allowlisted env (no agent token, no engine secrets).
        self._campaign_evals = CampaignEvalRunner(
            self._manifest_store.agents_root, base_environment=agent_environment,
        )

        # Issue #290 — per-(agent_id, filename) sha256 cache for the
        # ``memory/outbox/`` watcher. Same idea as the notes hash but
        # keyed by filename because one agent can have many outbox
        # files in parallel. Cleared when the agent stops so re-spawn
        # forces re-emission (which the server dedups via
        # ``UniqueConstraint(room_id, sha256)``).
        self._artifact_last_hash: dict[tuple[str, str], str] = {}

    # ── Main loop ──────────────────────────────────────────────────────

    async def run(self) -> None:
        """Main WebSocket reconnection loop with exponential backoff."""
        # #688 — provision the pinned Pi before the first register so the
        # advertised pi-cli capability already points at the managed install.
        # Failure only means Pi agents can't start; the daemon still serves.
        try:
            await ensure_managed_pi()
        except Exception as exc:  # noqa: BLE001 — never block startup
            log.warning("managed_pi.provision_error", error=str(exc))
        backoff = RECONNECT_BASE
        while True:
            try:
                await self._connect_and_serve()
                backoff = RECONNECT_BASE
            except (
                websockets.exceptions.ConnectionClosed,
                websockets.exceptions.WebSocketException,
                OSError,
            ) as exc:
                self._record_disconnect(exc)
                log.warning(
                    "ws_disconnected",
                    error=str(exc),
                    reconnect_in=backoff,
                )
            except asyncio.CancelledError:
                log.info("daemon_cancelled")
                await self._spawner.drain()
                return

            # #550 — a successful self-update asks the daemon to exit so
            # systemd respawns it on the new version. Do NOT drain agents:
            # they outlive the restart and are re-adopted (#451).
            if self._exit_requested:
                log.info("daemon_exiting_for_update")
                return

            await asyncio.sleep(backoff)
            backoff = min(backoff * 2, RECONNECT_MAX)

    def _record_disconnect(self, exc: BaseException) -> None:
        status = getattr(getattr(exc, "response", None), "status_code", None)
        # The server closes an unauthenticated socket before accepting it,
        # which the handshake reports as HTTP 403.
        self.connection_state = (
            "auth_failed" if status in (401, 403) else "disconnected"
        )
        self.last_error = str(exc) or type(exc).__name__

    async def _connect_and_serve(self) -> None:
        """Establish WS connection and run message + report loops."""
        subprotocols = [
            websockets.Subprotocol("anygarden.v1"),
            websockets.Subprotocol(f"bearer.{self.machine_token}"),
        ]

        async with connect(
            self.server_url,
            subprotocols=subprotocols,
        ) as ws:
            self._ws = ws
            log.info("ws_connected", url=self.server_url)

            await self._register()
            self.connection_state = "connected"
            self.last_error = None

            # #451 — re-adopt agent processes that outlived a daemon
            # restart. Must run AFTER register (we're connected) and
            # BEFORE the first report/reconcile: re-adopt restores
            # ``_running_generations`` and ``Spawner._agents`` so the
            # reconcile generation gate suppresses duplicate spawns and
            # ``kill`` can reach the existing process group. Idempotent
            # across reconnects (already-adopted agents are skipped).
            await self._readopt_running_agents()

            # Send initial report so server knows which agents survived a reconnect
            await self._report_actual_state()

            # Run report loop and message handler concurrently
            report_task = asyncio.create_task(self._report_loop())
            try:
                async for raw_msg in ws:
                    try:
                        data = json.loads(raw_msg)
                        await self._handle(data)
                    except json.JSONDecodeError:
                        log.warning("invalid_json", raw=str(raw_msg)[:200])
                    except Exception as exc:
                        log.error("handle_error", error=str(exc))
            finally:
                report_task.cancel()
                try:
                    await report_task
                except asyncio.CancelledError:
                    pass
                self._ws = None

    async def _register(self) -> None:
        """Send register frame with detected capabilities + system info."""
        capabilities = _engine_capabilities(await detect_engines())
        # Static system info (issue #523) — best-effort, never blocks register.
        system_info = collect_system_info()
        frame = RegisterFrame(
            machine_id=self.machine_id,
            capabilities=capabilities,
            labels=self.labels,
            system_info=system_info,
            daemon_version=__version__,  # #546
            # Phase 5 boundary support only. Root enforcement and audit
            # signing are intentionally absent, so the cluster must reject
            # every write activation from this daemon version.
            control_capabilities=[
                *(
                    [
                        managed_workspace.CAPABILITY,
                        managed_workspace.EDIT_CAPABILITY,
                        managed_workspace.FILES_CAPABILITY,
                        workspace_transfer.CAPABILITY,
                    ]
                    if managed_workspace.supported() else []
                ),
                "agent_generation_reports_v1",
                disk_instructions.CAPABILITY,
                "direct_endpoint_v1",
                "pi_native_auth_v1",
                "workspace_attach_v1",
                "workspace_receipt_signing_v1",
            ],
            workspace_catalog=self._workspace_registry.list_descriptors(),
            workspace_signing_public_key=self._workspace_signer.public_key,
        )
        await self._send(frame.model_dump())
        log.info(
            "registered",
            machine_id=self.machine_id,
            capabilities=len(capabilities),
            hostname=system_info.hostname,
            lan_ip=system_info.lan_ip,
            cpu_cores=system_info.cpu_cores,
            memory_gb=system_info.memory_gb,
        )

    async def _readopt_running_agents(self) -> None:
        """Re-adopt agent processes that survived a daemon restart (#451).

        Reads every persisted ``runtime.json`` (via ``ManifestStore``)
        and, for each one whose recorded process group is still alive and
        passes the PID-recycle guard, registers it with the spawner and
        restores ``_running_generations[agent_id]`` to the generation
        stamped at spawn time. Dead / recycled runtimes are cleared by
        ``Spawner.adopt``.

        Restoring ``_running_generations`` BEFORE the first reconcile is
        what makes the generation gate (``current_gen >= generation``)
        short-circuit instead of spawning a duplicate. Agents already
        tracked in memory (e.g. a WS reconnect without a process restart)
        are skipped so adopt stays idempotent.
        """
        adopted = 0
        for agent_id, runtime in self._manifest_store.list_runtimes():
            # Skip agents we already track (reconnect, not a cold start).
            if self._spawner.get_running(agent_id) is not None:
                continue

            generation = runtime.get("generation", 0)
            if self._spawner.adopt(
                agent_id,
                runtime,
                handle_stopped=self._on_agent_stopped,
                handle_crashed=self._on_agent_crashed,
            ):
                # Restore the generation reservation so the reconcile
                # gate treats this agent as already-at-generation.
                if isinstance(generation, int):
                    self._running_generations[agent_id] = generation
                else:
                    self._running_generations[agent_id] = 0

                # A stopped manifest is a durable high-watermark. It may
                # have been persisted immediately before the daemon exited,
                # while the old process survived that exit. Enforce the
                # tombstone before the first report so a cold restart cannot
                # re-advertise or retain the fenced process.
                manifest = self._manifest_store.load(agent_id)
                runtime_generation = self._running_generations[agent_id]
                if (
                    manifest is not None
                    and manifest.desired_state == "stopped"
                    and manifest.generation >= runtime_generation
                ):
                    log.warning(
                        "readopt_fenced_by_tombstone",
                        agent_id=agent_id,
                        runtime_generation=runtime_generation,
                        tombstone_generation=manifest.generation,
                    )
                    await self._spawner.kill(agent_id)
                    self._running_generations.pop(agent_id, None)
                    continue
                adopted += 1

        if adopted:
            log.info("agents_readopted", count=adopted)

    async def _report_loop(self) -> None:
        """Send report_actual_state every REPORT_INTERVAL seconds."""
        while True:
            await asyncio.sleep(REPORT_INTERVAL)
            await self._report_actual_state()

    # ── Frame dispatch ─────────────────────────────────────────────────

    async def _handle(self, data: dict) -> None:
        """Dispatch incoming server frame to the appropriate handler."""
        frame = parse_server_frame(data)

        match frame.type:
            case "managed_workspace_request":
                await self._handle_managed_workspace(frame)
            case "workspace_transfer_request":
                # A transfer can take minutes; keep serving other frames.
                task = asyncio.create_task(self._handle_workspace_transfer(frame))
                self._transfer_tasks.add(task)
                task.add_done_callback(self._transfer_tasks.discard)
            case "sync_desired_state":
                await self._handle_sync_desired_state(frame)
            case "sync_batch":
                await self._handle_sync_batch(frame)
            case "token_grant":
                self._handle_token_grant(frame)
            case "drain":
                await self._handle_drain()
            case "ping":
                await self._report_actual_state()
            case "rotate_token":
                await self._handle_rotate_token(frame)
            case "agent_memory_shared_file_write":
                await self._handle_agent_memory_shared_file_write(frame)
            case "agent_memory_shared_file_delete":
                await self._handle_agent_memory_shared_file_delete(frame)
            case "agent_memory_update_ack":
                await self._handle_memory_update_ack(frame)
            case "agent_instructions_ack":
                await self._handle_instructions_ack(frame)
            case "agent_instructions_request":
                await self._handle_instructions_request(frame)
            case "agent_room_memory_snapshot":
                await self._handle_room_memory_snapshot(frame)
            case "self_update":
                await self._handle_self_update(frame)
            case "engine_check":
                await self._handle_engine_check(frame)
            case "engine_rescan":
                # A first managed Pi install can take minutes; keep serving
                # frames meanwhile, and fold repeated clicks into one run.
                if self._rescan_task is None or self._rescan_task.done():
                    self._rescan_task = asyncio.create_task(self._handle_engine_rescan())
            case "engine_update":
                await self._handle_engine_update(frame)
            case "workspace_attach_request":
                await self._handle_workspace_attach_request(frame)
            case "workspace_revoke":
                await self._handle_workspace_revoke(frame)
            case "campaign_eval_request":
                await self._handle_campaign_eval_request(frame)

    def _transfer_url(self, ticket_id: str) -> str:
        base = _base_url_from_machine_url(self.server_url)
        if base.startswith("ws://"):
            base = "http://" + base[len("ws://"):]
        elif base.startswith("wss://"):
            base = "https://" + base[len("wss://"):]
        return f"{base}/api/v1/machine-transfers/{ticket_id}"

    async def _handle_workspace_transfer(self, frame: WorkspaceTransferRequestFrame) -> None:
        running = self._spawner.get_running(frame.agent_id)
        kwargs = {
            "running_generation": self._running_generations.get(frame.agent_id),
            "running_pid": running.pid if running else None,
            "running_started_at": running.started_at if running else None,
        }
        outcome = await asyncio.to_thread(
            run_workspace_transfer,
            self._manifest_store.agents_root,
            frame,
            self._transfer_url(frame.ticket_id or ""),
            kwargs,
            self._transfer_client_factory,
        )
        await self._send(WorkspaceTransferResultFrame(
            request_id=frame.request_id, agent_id=frame.agent_id, **outcome,
        ).model_dump())

    def _eval_job(self, frame: CampaignEvalRequestFrame) -> EvalJob:
        # #956 — the evaluator runs where the agent works (codex-cli:
        # ``workspace/``), which only this machine's manifest knows.
        manifest = self._manifest_store.load(frame.agent_id)
        return EvalJob(
            job_id=frame.job_id,
            agent_id=frame.agent_id,
            command=frame.command,
            timeout_sec=frame.timeout_sec,
            cwd=frame.cwd,
            pin_paths=tuple(frame.pin_paths),
            expected_pins=frame.expected_pins,
            score_key=frame.score_key,
            work_dir=work_dir_name(manifest.engine) if manifest is not None else ".",
        )

    async def _handle_campaign_eval_request(self, frame: CampaignEvalRequestFrame) -> None:
        """#930 — acknowledge at once; the job reports its result later."""
        job = self._eval_job(frame)
        accepted, reason = await self._campaign_evals.submit(job, self._send)
        await self._send(CampaignEvalAckFrame(
            request_id=frame.request_id, job_id=frame.job_id,
            accepted=accepted, reason=reason,
        ).model_dump())

    async def _handle_managed_workspace(self, frame: ManagedWorkspaceRequestFrame) -> None:
        lock = self._agent_locks.setdefault(frame.agent_id, asyncio.Lock())
        async with lock:
            running = self._spawner.get_running(frame.agent_id)
            kwargs = {
                "operation": frame.operation,
                "path": frame.path,
                "running_generation": self._running_generations.get(frame.agent_id),
                "running_pid": running.pid if running else None,
                "running_started_at": running.started_at if running else None,
            }
            if frame.operation in {"list", "read", "fetch"}:
                snapshot = await asyncio.to_thread(
                    managed_workspace.browse,
                    self._manifest_store.agents_root, frame.agent_id, frame.generation,
                    cursor=frame.cursor, **kwargs,
                )
            else:
                snapshot = await asyncio.to_thread(
                    managed_workspace.mutate,
                    self._manifest_store.agents_root, frame.agent_id, frame.generation,
                    edit_token=frame.edit_token or "",
                    content_base64=frame.content_base64,
                    text=frame.text,
                    expected_sha256=frame.expected_sha256,
                    new_name=frame.new_name,
                    **kwargs,
                )
        await self._send(ManagedWorkspaceResultFrame(
            request_id=frame.request_id, agent_id=frame.agent_id,
            generation=frame.generation, snapshot=snapshot,
        ).model_dump())

    async def _handle_workspace_attach_request(self, frame: Any) -> None:
        """Verify local registration/consent without attaching a path."""

        accepted, reason, descriptor = self._workspace_registry.verify_and_consume(
            workspace_id=frame.workspace_id,
            agent_id=frame.agent_id,
            room_id=frame.room_id,
            mode=frame.mode,
            fingerprint=frame.fingerprint,
            allowlist_digest=frame.allowlist_hash,
            consent_proof=frame.consent_proof,
        )
        receipt = WorkspaceAttachReceiptFrame(
            attachment_id=frame.attachment_id,
            workspace_id=frame.workspace_id,
            agent_id=frame.agent_id,
            epoch=frame.epoch,
            status="verified" if accepted else "denied",
            reason="local_registration_verified" if accepted else reason,
            label=descriptor.get("label") if descriptor else None,
            fingerprint=descriptor.get("fingerprint") if descriptor else None,
            allowlist_hash=descriptor.get("allowlist_hash") if descriptor else None,
            # Deliberately no workspace_read_root_v1,
            # workspace_write_root_v1, or workspace_audit_signing_v1.
            capabilities=[
                "workspace_attach_v1",
                "workspace_receipt_signing_v1",
            ],
        )
        receipt.signature = self._workspace_signer.sign(receipt.model_dump())
        await self._send(receipt.model_dump())

    async def _handle_workspace_revoke(self, frame: Any) -> None:
        """Stop the full process tree before acknowledging revocation."""

        running = self._spawner.get_running(frame.agent_id)
        status = "not_running"
        reason = None
        try:
            if running is not None:
                await self._spawner.kill(frame.agent_id)
                self._running_generations.pop(frame.agent_id, None)
                status = "stopped"
        except Exception as exc:  # pragma: no cover - defensive boundary
            status = "failed"
            reason = type(exc).__name__
        receipt = WorkspaceRevokeReceiptFrame(
            attachment_id=frame.attachment_id,
            agent_id=frame.agent_id,
            epoch=frame.epoch,
            status=status,
            reason=reason,
        )
        receipt.signature = self._workspace_signer.sign(receipt.model_dump())
        await self._send(receipt.model_dump())

    # ── Desired-state handlers ─────────────────────────────────────────

    async def _handle_sync_desired_state(self, frame: Any) -> None:
        """Handle a single agent's desired state declaration."""
        await self._save_desired_frame(frame)
        await self._reconcile_agent(frame.agent_id)

    async def _handle_sync_batch(self, frame: Any) -> None:
        """Handle a batch of agent desired states.

        ``frame.is_full_snapshot`` distinguishes two semantics (#185):

        * True (default): the batch is the full desired set for this
          machine. Agents running locally but missing from the batch
          are orphans and get stopped.
        * False: the batch is a targeted update. Only the listed
          agents are reconciled; anything absent stays untouched. A
          server-side bug that produces an empty partial batch must
          not mass-kill local agents.
        """
        # Save all manifests
        desired_ids: set[str] = set()
        for agent_frame in frame.agents:
            await self._save_desired_frame(agent_frame)
            desired_ids.add(agent_frame.agent_id)

        if frame.is_full_snapshot:
            # Kill orphans: agents running locally but not in the batch.
            # Hold the per-agent lock around each kill so the orphan
            # pop doesn't clobber a concurrent reservation left by a
            # newer ``_reconcile_agent`` (#183).
            running_list = self._spawner.list_running()
            for info in running_list:
                agent_id = info["agent_id"]
                if agent_id not in desired_ids:
                    log.info("killing_orphan", agent_id=agent_id)
                    async with self._lock_for(agent_id):
                        self._persist_stop_tombstone(agent_id)
                        await self._spawner.kill(agent_id)
                        self._running_generations.pop(agent_id, None)

        # Reconcile all desired agents
        for agent_frame in frame.agents:
            await self._reconcile_agent(agent_frame.agent_id)

    def _lock_for(self, agent_id: str) -> asyncio.Lock:
        """Return (creating if absent) the per-agent serialization lock."""
        lock = self._agent_locks.get(agent_id)
        if lock is None:
            lock = asyncio.Lock()
            self._agent_locks[agent_id] = lock
        return lock

    async def _save_desired_frame(self, frame: SyncDesiredStateFrame) -> bool:
        """Persist a desired-state frame behind its durable generation fence.

        Manifest load/compare/write is serialized with reconcile and spawn for
        this agent. A rejected frame still causes reconciliation by its caller:
        the persisted tombstone must win operationally as well as on disk.
        """
        async with self._lock_for(frame.agent_id):
            previous = self._manifest_store.load(frame.agent_id)
            accepted = self._manifest_store.save_if_authoritative(frame)
            current = self._manifest_store.load(frame.agent_id)
            if (accepted and current is not None and current.desired_state == "running"
                    and self._running_generations.get(frame.agent_id) == current.generation):
                for room_id, snapshot in current.room_memories.items():
                    old = previous.room_memories.get(room_id) if previous else None
                    if old != snapshot:
                        self._install_room_memory(
                            frame.agent_id, snapshot,
                            overwrite=not self._room_memory_is_accepted_echo(frame.agent_id, snapshot, old),
                        )
        if not accepted:
            log.warning(
                "stale_desired_state_rejected",
                agent_id=frame.agent_id,
                generation=frame.generation,
                desired_state=frame.desired_state,
            )
            if frame.desired_state == "running" and frame.generation == current.generation:
                # Not a late frame: the server still wants the start this
                # machine gave up on, because the notice never reached it.
                await self._send_gave_up(
                    frame.agent_id,
                    frame.generation,
                    "The machine had already stopped restarting this agent",
                )
        return accepted

    def _persist_stop_tombstone(self, agent_id: str) -> None:
        """Persist a stopped high-watermark for an authoritative local kill.

        Full snapshots express absence as an authoritative stop. Preserve the
        highest generation known from the manifest or in-memory reservation so
        a delayed running frame at that generation cannot revive the orphan.
        The caller must hold the matching per-agent lock.
        """
        current = self._manifest_store.load(agent_id)
        generation = self._running_generations.get(agent_id, 0)
        if current is not None:
            generation = max(generation, current.generation)
            tombstone = current.model_copy(
                update={"desired_state": "stopped", "generation": generation}
            )
        else:
            tombstone = SyncDesiredStateFrame(
                agent_id=agent_id,
                desired_state="stopped",
                generation=generation,
            )
        self._manifest_store.save_if_authoritative(tombstone)

    async def _reconcile_agent(self, agent_id: str) -> None:
        """Reconcile a single agent's actual state toward its desired state."""
        if self._draining:
            return
        manifest = self._manifest_store.load(agent_id)
        if manifest is None:
            return

        # Serialize per-agent reconcile decisions (#183). Without this
        # lock, two sync_desired_state frames landing back to back for
        # the same agent could both clear the generation check before
        # either one completed, dispatching duplicate spawn tasks.
        # Different agents use different locks so cross-agent reconcile
        # stays parallel.
        should_dispatch_spawn = False
        async with self._lock_for(agent_id):
            running = self._spawner.get_running(agent_id)

            if manifest.desired_state == "stopped":
                token_future = self._token_futures.get(agent_id)
                if token_future is not None and not token_future.done():
                    token_future.cancel()
                if running is not None:
                    log.info("stopping_agent", agent_id=agent_id)
                    # #219 — annotate BEFORE kill so the report we push
                    # out next carries the stopping badge; the periodic
                    # 30s loop would otherwise leave admins staring at
                    # a stale ``running`` until the kill completes.
                    self._mark_transitional(agent_id, "stopping")
                    await self._report_actual_state()
                    await self._spawner.kill(agent_id)
                self._running_generations.pop(agent_id, None)
                return

            # desired_state == "running". ``_running_generations`` holds
            # either the completed spawn's gen OR a pre-reservation for
            # an in-flight spawn; in both cases, a request at the same
            # or lower gen is already-covered.
            current_gen = self._running_generations.get(agent_id, -1)
            if current_gen >= manifest.generation:
                return

            if running is not None:
                log.info(
                    "killing_old_generation",
                    agent_id=agent_id,
                    current=current_gen,
                    desired=manifest.generation,
                )
                await self._spawner.kill(agent_id)

            # A newer desired generation fences an in-flight token round trip.
            # The old intent's cleanup is identity-checked below.
            token_future = self._token_futures.get(agent_id)
            if token_future is not None and not token_future.done():
                token_future.cancel()

            # Reset crash budget since this is a server-driven reconcile
            # (not a crash-driven restart).
            budget = self._crash_budgets.get(agent_id)
            if budget is not None:
                budget.reset()

            # Pre-reserve the generation BEFORE dispatching the spawn
            # task. Any concurrent reconcile at this gen or lower will
            # now short-circuit on the ``current_gen >= ...`` check above
            # instead of racing to dispatch a duplicate spawn. On spawn
            # failure, ``_request_token_and_spawn`` rolls this back.
            self._running_generations[agent_id] = manifest.generation
            # #219 — mark starting so the immediate report (and any
            # periodic report before the spawn completes) surfaces the
            # transition to admins.
            self._mark_transitional(agent_id, "starting")
            should_dispatch_spawn = True

        # Dispatch OUTSIDE the lock: ``_request_token_and_spawn`` awaits
        # a Future resolved by the WS message loop delivering a
        # token_grant frame. Awaiting inline would block the loop and
        # deadlock; the original code handled this with ``create_task``
        # but without the lock+reservation above, the dispatch itself
        # raced.
        if should_dispatch_spawn:
            # Push the ``starting`` annotation out before the spawn task
            # yields — otherwise admins wait one 30s report cycle to see
            # anything. Done outside the lock so ``_send`` doesn't
            # serialize reconciles across agents.
            await self._report_actual_state()
            task = asyncio.create_task(self._request_token_and_spawn(agent_id, manifest))
            self._spawn_tasks.add(task)
            task.add_done_callback(self._spawn_task_done)

    def _spawn_task_done(self, task: asyncio.Task) -> None:
        self._spawn_tasks.discard(task)
        if task.cancelled() or task.exception() is not None:
            self._spawn_failed_unconfirmed = True

    async def _request_token_and_spawn(
        self,
        agent_id: str,
        manifest: SyncDesiredStateFrame,
    ) -> None:
        """Request an agent token from the server, then spawn the agent."""
        if self._draining:
            return
        owner = (manifest.generation, str(uuid4()))
        async with self._lock_for(agent_id):
            current = self._manifest_store.load(agent_id)
            if (current is None or current.desired_state != "running"
                    or current.generation != manifest.generation):
                return
            running = self._spawner.get_running(agent_id)
            if (running is not None
                    and isinstance(running.generation, int)
                    and running.generation >= manifest.generation):
                self._running_generations[agent_id] = running.generation
                return
            previous = self._spawn_owners.get(agent_id)
            pending = self._token_futures.get(agent_id)
            if (previous is not None and previous[0] == manifest.generation
                    and pending is not None):
                return
            if pending is not None and not pending.done():
                pending.cancel()
            self._spawn_owners[agent_id] = owner
        try:
            await self._spawn_owned(agent_id, manifest, owner)
        finally:
            async with self._lock_for(agent_id):
                if self._spawn_owners.get(agent_id) == owner:
                    self._spawn_owners.pop(agent_id, None)

    async def _clear_spawn_transitional(
        self, agent_id: str, owner: tuple[int, str]
    ) -> None:
        async with self._lock_for(agent_id):
            if (self._spawn_owners.get(agent_id) == owner
                    and self._running_generations.get(agent_id) in {None, owner[0]}):
                self._clear_transitional(agent_id)

    async def _spawn_owned(
        self, agent_id: str, manifest: SyncDesiredStateFrame, owner: tuple[int, str]
    ) -> None:
        # Create a future for the token grant
        loop = asyncio.get_running_loop()
        future: asyncio.Future[str] = loop.create_future()
        self._token_futures[agent_id] = future

        # Send token request
        token_req = TokenRequestFrame(agent_ids=[agent_id], request_id=owner[1])

        try:
            await self._send(token_req.model_dump())
            agent_token = await asyncio.wait_for(future, timeout=TOKEN_REQUEST_TIMEOUT)
        except asyncio.CancelledError:
            # Preserve real task cancellation (daemon shutdown). A stop fence
            # cancels only the token Future, leaving this task uncancelled.
            current_task = asyncio.current_task()
            if current_task is not None and current_task.cancelling():
                raise
            log.info(
                "token_request_fenced",
                agent_id=agent_id,
                generation=manifest.generation,
            )
            await self._rollback_reservation(agent_id, manifest.generation, owner=owner)
            await self._clear_spawn_transitional(agent_id, owner)
            await self._report_actual_state()
            return
        except asyncio.TimeoutError:
            log.error("token_request_timeout", agent_id=agent_id)
            # Roll back the pre-reservation so a retry can proceed.
            await self._rollback_reservation(agent_id, manifest.generation, owner=owner)
            await self._clear_spawn_transitional(agent_id, owner)
            return
        finally:
            if self._token_futures.get(agent_id) is future:
                self._token_futures.pop(agent_id, None)

        # Build SpawnManifest from manifest + token
        spawn_manifest = SpawnManifest(
            agent_id=agent_id,
            engine=manifest.engine,
            agent_token=agent_token,
            profile_yaml=manifest.profile_yaml,
            rooms=list(manifest.rooms),
            server_url="",  # spawner uses its own agent_server_url
            name=manifest.name,
            agents_md=manifest.agents_md,
            files=dict(manifest.files),
            instructions_revision=manifest.instructions_revision,
            # ``manifest`` came from ``ManifestStore.load`` which returns
            # engine_secrets={} by design (disk storage strips secrets).
            # The freshest frame's secrets live in the in-memory cache.
            engine_secrets=self._manifest_store.get_secrets(agent_id),
            endpoint_configured=manifest.endpoint_configured,
            pi_auth_configured=manifest.pi_auth_configured,
            # Issue #237 — pass DB snapshot through so the spawner can
            # materialize ``memory/notes.md`` on cold start. ``getattr``
            # keeps compatibility with pre-#237 frames that omit the field.
            memory_md=getattr(manifest, "memory_md", None),
            room_memories={room_id: snapshot.model_dump()
                           for room_id, snapshot in manifest.room_memories.items()},
            reasoning_effort=manifest.reasoning_effort,
            model=manifest.model,
            provider=manifest.provider,
            # Issue #309 — semantic permission tier propagated from
            # the cluster's sync frame. ``getattr`` keeps in-memory
            # manifests from pre-#309 schema revisions compatible.
            permission_level=getattr(manifest, "permission_level", None),
            # Issue #493 — per-agent turn timeout propagated from the sync
            # frame. ``getattr`` keeps pre-#493 in-memory manifests compatible.
            turn_timeout_sec=getattr(manifest, "turn_timeout_sec", None),
            # Issue #277 — anygarden self-MCP bearer token from the
            # in-memory cache (manifest on disk strips it for the same
            # reasons engine_secrets are stripped).
            anygarden_mcp_token=self._manifest_store.get_anygarden_mcp_token(agent_id),
            workspace_attachment=getattr(manifest, "workspace_attachment", None),
            # Issue #451 — stamp the generation into runtime.json so a
            # restarted daemon can restore ``_running_generations`` on
            # re-adopt and the reconcile gate suppresses a duplicate spawn.
            generation=manifest.generation,
        )

        # The token round-trip is an unbounded wire-order gap: a stop or newer
        # generation may have been persisted while this coroutine waited.
        # Serialize the final manifest check with desired-state persistence and
        # keep the lock through spawn dispatch. Therefore either spawn is
        # ordered before the stop (which then kills it), or the stop tombstone
        # is visible here and the stale process is never created.
        fenced = False
        async with self._lock_for(agent_id):
            current = self._manifest_store.load(agent_id)
            if (
                self._draining
                or current is None
                or current.desired_state != "running"
                or current.generation != manifest.generation
                or self._spawn_owners.get(agent_id) != owner
                or self._running_generations.get(agent_id) != manifest.generation
            ):
                fenced = True
                result = None
            else:
                result = await self._spawner.spawn(spawn_manifest)

        if fenced:
            log.info(
                "spawn_fenced_by_manifest",
                agent_id=agent_id,
                generation=manifest.generation,
            )
            await self._rollback_reservation(agent_id, manifest.generation, owner=owner)
            await self._clear_spawn_transitional(agent_id, owner)
            await self._report_actual_state()
            return

        assert result is not None
        if result.success:
            # ``_running_generations[agent_id]`` was already pre-reserved
            # by ``_reconcile_agent`` at the requested generation, so
            # success leaves it in place. This log line is the single
            # point of truth for "spawn happened".
            log.info(
                "agent_spawned",
                agent_id=agent_id,
                pid=result.pid,
                generation=manifest.generation,
            )
        else:
            log.error(
                "spawn_failed",
                agent_id=agent_id,
                error=result.error,
            )
            await self._rollback_reservation(agent_id, manifest.generation, owner=owner)
        # #219 — the spawn is done (success or fail). Drop the
        # ``starting`` annotation so the final report reflects the true
        # state: running (if spawner.list_running picks it up) or
        # absent (server converges to stopped via absent-from-report).
        await self._clear_spawn_transitional(agent_id, owner)
        await self._report_actual_state()

    async def _rollback_reservation(
        self, agent_id: str, generation: int, *, owner: tuple[int, str] | None = None
    ) -> None:
        """Undo the pre-reservation in ``_running_generations`` for
        *agent_id* at *generation*, holding the per-agent lock so we
        don't clobber a higher generation reserved by a newer reconcile
        that arrived while this spawn was in flight (#183).
        """
        async with self._lock_for(agent_id):
            if owner is not None and self._spawn_owners.get(agent_id) != owner:
                return
            if self._spawner.get_running(agent_id) is not None:
                return
            if self._running_generations.get(agent_id) == generation:
                self._running_generations.pop(agent_id, None)

    # ── Token grant ────────────────────────────────────────────────────

    def _handle_token_grant(self, frame: Any) -> None:
        """Resolve the pending Future for a token request."""
        future = self._token_futures.get(frame.agent_id)
        owner = self._spawn_owners.get(frame.agent_id)
        # Production intents always require the echoed UUID. Untracked legacy
        # futures are retained solely for callers using the pre-correlation API.
        correlated = (frame.request_id == owner[1]) if owner else frame.request_id is None
        if future is not None and not future.done() and correlated:
            future.set_result(frame.agent_token)
        else:
            log.warning(
                "unexpected_token_grant",
                agent_id=frame.agent_id,
            )

    # ── Crash / stop callbacks ─────────────────────────────────────────

    async def _on_agent_stopped(self, agent_id: str, exit_code: int) -> None:
        """Callback when an agent exits normally (exit code 0)."""
        async with self._lock_for(agent_id):
            if self._spawner.get_running(agent_id) is not None:
                return
            self._running_generations.pop(agent_id, None)
        # #219 — process actually gone, release the transitional marker
        # so the next report is absent-from-report (→ server converges
        # to ``stopped``) instead of phantom-stopping.
        self._clear_transitional(agent_id)
        log.info("agent_stopped", agent_id=agent_id, exit_code=exit_code)
        await self._report_actual_state()

    async def _on_agent_crashed(
        self, agent_id: str, exit_code: int, stderr_tail: str
    ) -> None:
        """Callback when an agent crashes. Attempt local restart if budget allows."""
        async with self._lock_for(agent_id):
            if self._spawner.get_running(agent_id) is not None:
                return
            self._running_generations.pop(agent_id, None)
        # #219 — crash implies the spawn lifecycle ended, whatever
        # transitional marker was there (typically ``starting`` from a
        # still-booting spawn) must go before the crash-restart dispatch
        # below otherwise the restart's fresh ``starting`` marker gets
        # overwritten on the leak-grace timer rather than set explicitly.
        self._clear_transitional(agent_id)
        log.warning(
            "agent_crashed",
            agent_id=agent_id,
            exit_code=exit_code,
            stderr_tail=stderr_tail[:200],
        )

        manifest = self._manifest_store.load(agent_id)
        if self._draining or manifest is None or manifest.desired_state != "running":
            await self._report_actual_state()
            return

        if manifest.restart_policy == "stop":
            await self._report_actual_state()
            return

        # Get or create crash budget for this agent
        budget = self._crash_budgets.get(agent_id)
        if budget is None:
            budget = CrashBudget(
                max_restarts=manifest.max_restarts,
                window_seconds=manifest.restart_window_seconds,
            )
            self._crash_budgets[agent_id] = budget

        if budget.record_crash():
            # Budget allows restart. Pre-reserve the generation under
            # the per-agent lock so a concurrent server reconcile for
            # the same agent_id short-circuits on its
            # ``current_gen >= manifest.generation`` check instead of
            # dispatching a second, duplicate spawn (#183). If the
            # server's reconcile reserved first (newer gen), we honour
            # it and skip the crash restart.
            should_spawn = False
            async with self._lock_for(agent_id):
                current = self._running_generations.get(agent_id, -1)
                if current < manifest.generation:
                    self._running_generations[agent_id] = manifest.generation
                    should_spawn = True

            log.info(
                "crash_restart",
                agent_id=agent_id,
                crash_count=budget.crash_count,
                max_restarts=manifest.max_restarts,
                dispatched=should_spawn,
            )
            if should_spawn:
                await self._request_token_and_spawn(agent_id, manifest)
        else:
            # Budget exhausted
            log.warning(
                "crash_budget_exhausted",
                agent_id=agent_id,
                crash_count=budget.crash_count,
            )
            # Tell the server first: the report below no longer lists this
            # agent, and only this frame says why (#1114). The server keeps the
            # placement and stops the agent there.
            last_line = next(
                (line.strip() for line in reversed(stderr_tail.splitlines()) if line.strip()), ""
            )
            await self._send_gave_up(
                agent_id,
                manifest.generation,
                f"Crash budget exhausted ({budget.crash_count} "
                f"crashes in {manifest.restart_window_seconds}s)"
                + (f": {last_line[:300]}" if last_line else ""),
            )
            # Mark the manifest stopped too. Without this, a daemon restart
            # would ``load_all_running()`` it and re-spawn the agent (#182).
            try:
                self._manifest_store.update_desired_state(agent_id, "stopped")
            except FileNotFoundError:
                pass
            await self._report_actual_state()

    async def _send_gave_up(self, agent_id: str, generation: int, reason: str) -> None:
        """Tell the server this machine stopped restarting an agent."""
        frame = RequestReplacementFrame(
            agent_id=agent_id, generation=generation, reason=reason
        )
        await self._send(frame.model_dump())

    # ── Report actual state ────────────────────────────────────────────

    async def _report_actual_state(self) -> None:
        """Build and send a ReportActualStateFrame from current state.

        Merges two sources (#219):

        - ``_spawner.list_running()`` — concrete processes this daemon
          currently owns. The default state is ``running``.
        - ``_transitional_states`` — short-lived ``starting`` /
          ``stopping`` annotations set by ``_reconcile_agent`` on
          spawn/kill dispatch. When an entry exists, it takes
          precedence over the spawner's ``running`` (for ``stopping``
          where the process is still alive) or stands alone (for
          ``starting`` where no process exists yet).

        Entries that have been in ``_transitional_states`` longer than
        ``TRANSITIONAL_LEAK_GRACE`` seconds without a corresponding
        running process are pruned here as a safety net — if the
        normal callback path missed clearing the annotation (for
        example the daemon was restarted mid-spawn) the entry
        shouldn't linger forever.
        """
        now = time.time()
        self._prune_stale_transitional(now)

        agents: list[AgentActual] = []
        seen: set[str] = set()

        for info in self._spawner.list_running():
            agent_id = info["agent_id"]
            seen.add(agent_id)
            state = self._transitional_states.get(agent_id) or "running"
            agents.append(
                AgentActual(
                    agent_id=agent_id,
                    actual_state=state,
                    pid=info.get("pid"),
                    engine=info.get("engine", ""),
                    generation=self._running_generations.get(agent_id, 0),
                    uptime_seconds=info.get("uptime_seconds", 0),
                )
            )

        # Starting agents have no process yet — emit them separately so
        # the server sees the transition immediately rather than
        # interpreting "not in the report" as stopped.
        for agent_id, state in self._transitional_states.items():
            if agent_id in seen:
                continue
            if state != "starting":
                continue
            agents.append(
                AgentActual(
                    agent_id=agent_id,
                    actual_state="starting",
                    generation=self._running_generations.get(agent_id, 0),
                )
            )

        frame = ReportActualStateFrame(agents=agents)
        await self._send(frame.model_dump())

        # Issue #237 — piggy-back the memory sync on the same report
        # tick. Cheap (sha256 of a markdown file per running agent),
        # avoids spinning up a parallel scheduler. Failures are logged
        # but never abort the report path — sync-back is best-effort.
        try:
            await self._flush_memory_updates()
        except Exception as exc:  # pragma: no cover — defensive
            log.warning("memory_flush_failed", error=str(exc))
        try:
            await self._flush_instruction_updates()
        except Exception as exc:  # pragma: no cover — defensive
            log.warning("instructions_flush_failed", error=str(exc))

        # Issue #290 — same cadence for the room-artifact outbox.
        try:
            await self._flush_outbox_artifacts()
        except Exception as exc:  # pragma: no cover — defensive
            log.warning("artifact_flush_failed", error=str(exc))

    def _room_memory_is_accepted_echo(self, agent_id, snapshot, previous):
        import hashlib

        pending = self._memory_pending.get((agent_id, snapshot.room_id, snapshot.generation))
        return (
            pending is not None and previous is not None
            and snapshot.session_epoch == previous.session_epoch
            and snapshot.revision > pending["base_revision"]
            and hashlib.sha256(snapshot.memory_md.encode()).hexdigest() == pending["digest"]
        )

    def _install_room_memory(self, agent_id, snapshot, *, overwrite=True):
        import hashlib

        from anygarden.machine.room_memory import write_room_notes

        key = (agent_id, snapshot.room_id, snapshot.generation)
        if overwrite:
            write_room_notes(
                self._spawner.get_agent_root(agent_id), snapshot.room_id,
                snapshot.memory_md, preserve_current=True,
            )
        self._memory_last_hash[key] = hashlib.sha256(snapshot.memory_md.encode()).hexdigest()
        self._memory_pending.pop(key, None)
        self._memory_rejected.discard(key)

    async def _handle_room_memory_snapshot(self, frame: AgentRoomMemorySnapshotFrame):
        async with self._lock_for(frame.agent_id):
            snapshot = frame.room_memory
            if (frame.generation != snapshot.generation
                    or self._running_generations.get(frame.agent_id) != frame.generation):
                return
            current = self._manifest_store.load(frame.agent_id)
            previous = current.room_memories.get(snapshot.room_id) if current else None
            accepted_echo = self._room_memory_is_accepted_echo(frame.agent_id, snapshot, previous)
            if not self._manifest_store.update_room_memory(frame.agent_id, snapshot):
                return
            try:
                self._install_room_memory(frame.agent_id, snapshot, overwrite=not accepted_echo)
            except (OSError, ValueError, UnicodeError):
                log.warning("room_memory_snapshot_file_rejected", agent_id=frame.agent_id,
                            room_id=snapshot.room_id)

    async def _handle_memory_update_ack(self, frame: AgentMemoryUpdateAckFrame):
        async with self._lock_for(frame.agent_id):
            key = (frame.agent_id, frame.room_id, frame.generation)
            pending = self._memory_pending.get(key)
            if (self._running_generations.get(frame.agent_id) != frame.generation
                    or pending is None or pending["base_revision"] != frame.base_revision):
                return
            snapshot = frame.room_memory
            if snapshot is None:
                self._memory_pending.pop(key, None)
                self._memory_rejected.add(key)
                return
            if (snapshot.room_id != frame.room_id or snapshot.generation != frame.generation
                    or not self._manifest_store.update_room_memory(frame.agent_id, snapshot)):
                return
            # An accepted older body must not erase a newer local append.
            # Conflicts install server authority and retain local bytes in an archive.
            try:
                self._install_room_memory(
                    frame.agent_id, snapshot, overwrite=frame.status != "accepted",
                )
            except (OSError, ValueError, UnicodeError):
                log.warning("room_memory_ack_file_rejected", agent_id=frame.agent_id,
                            room_id=frame.room_id)
                return
            if frame.status == "rejected":
                self._memory_rejected.add(key)

    # ── #908 disk-sourced instructions ────────────────────────────────

    #: Resend an unacknowledged snapshot after this many seconds.
    INSTRUCTIONS_RESEND_AFTER = 60.0

    def _instructions_root(self, agent_id: str) -> Path:
        from anygarden.machine.agent_dir import validate_agent_id

        validate_agent_id(agent_id)
        return self._spawner.get_agent_root(agent_id)

    def _write_instructions_file(self, root: Path, user_area: str) -> None:
        managed = Spawner.render_managed_block(disk_instructions.read_skill_bodies(root))
        safe_write_text(
            root / disk_instructions.AGENTS_MD,
            disk_instructions.compose(user_area, managed),
            mode=0o600,
        )

    @staticmethod
    def _snapshot_payload(snapshot: disk_instructions.InstructionSnapshot) -> dict:
        return {"agents_md": snapshot.agents_md, "skills": dict(snapshot.skills)}

    async def _flush_instruction_updates(self) -> None:
        """Report instructions that changed on disk since the last sync."""
        now = time.monotonic()
        for info in self._spawner.list_running():
            agent_id = info["agent_id"]
            manifest = self._manifest_store.load(agent_id)
            if (manifest is None or manifest.instructions_revision is None
                    or manifest.desired_state != "running"):
                continue
            async with self._lock_for(agent_id):
                root = self._instructions_root(agent_id)
                receipt = disk_instructions.read_receipt(root)
                if receipt is None:
                    continue
                try:
                    snapshot = await asyncio.to_thread(disk_instructions.collect, root)
                except (disk_instructions.SnapshotTooLarge, UnicodeDecodeError, OSError) as exc:
                    if agent_id not in self._instructions_too_large:
                        self._instructions_too_large.add(agent_id)
                        log.warning("instructions_sync_skipped", agent_id=agent_id, error=str(exc))
                    continue
                self._instructions_too_large.discard(agent_id)
                digest = snapshot.digest()
                if digest == receipt.digest:
                    self._instructions_pending.pop(agent_id, None)
                    continue
                # One update in flight at a time: a second one on the same
                # base would be rejected and the older copy installed over
                # the newer edit. The next tick sends it once acknowledged.
                pending = self._instructions_pending.get(agent_id)
                if pending is not None and now - pending[1] < self.INSTRUCTIONS_RESEND_AFTER:
                    continue
                self._instructions_pending[agent_id] = (digest, now)
                frame = AgentInstructionsUpdateFrame(
                    agent_id=agent_id,
                    generation=manifest.generation,
                    base_revision=receipt.revision,
                    digest=digest,
                    snapshot=self._snapshot_payload(snapshot),
                )
            await self._send(frame.model_dump())

    async def _handle_instructions_ack(self, frame: AgentInstructionsAckFrame) -> None:
        async with self._lock_for(frame.agent_id):
            try:
                root = self._instructions_root(frame.agent_id)
            except ValueError:
                return
            if frame.status == "accepted":
                disk_instructions.write_receipt(
                    root, disk_instructions.Receipt(frame.revision, frame.digest)
                )
                pending = self._instructions_pending.get(frame.agent_id)
                if pending is not None and pending[0] == frame.digest:
                    self._instructions_pending.pop(frame.agent_id, None)
                return
            # Rejected: the server moved on (a restore, or another machine's
            # report). Install its snapshot and keep the local copy.
            if frame.snapshot is None:
                return
            snapshot = disk_instructions.InstructionSnapshot.of(
                frame.snapshot.agents_md, frame.snapshot.skills
            )
            try:
                current = await asyncio.to_thread(disk_instructions.collect, root)
            except (disk_instructions.SnapshotTooLarge, UnicodeDecodeError, OSError):
                current = None
            if current is not None and current.digest() == snapshot.digest():
                # The server already holds what is on disk (e.g. a resent
                # update it had accepted); only the receipt was behind.
                disk_instructions.write_receipt(
                    root, disk_instructions.Receipt(frame.revision, snapshot.digest())
                )
                self._instructions_pending.pop(frame.agent_id, None)
                return
            try:
                await asyncio.to_thread(disk_instructions.archive, root, "conflict")
                await asyncio.to_thread(disk_instructions.write_skills, root, snapshot.skills)
                self._write_instructions_file(root, snapshot.agents_md)
            except (OSError, ValueError) as exc:
                log.warning("instructions_conflict_install_failed", agent_id=frame.agent_id, error=str(exc))
                return
            disk_instructions.write_receipt(
                root, disk_instructions.Receipt(frame.revision, snapshot.digest())
            )
            self._instructions_pending.pop(frame.agent_id, None)

    async def _handle_instructions_request(self, frame: AgentInstructionsRequestFrame) -> None:
        result = await self._apply_instructions_request(frame)
        await self._send(result.model_dump())

    async def _apply_instructions_request(
        self, frame: AgentInstructionsRequestFrame
    ) -> AgentInstructionsResultFrame:
        def reply(status, **values) -> AgentInstructionsResultFrame:
            return AgentInstructionsResultFrame(
                request_id=frame.request_id, agent_id=frame.agent_id, status=status, **values
            )

        async with self._lock_for(frame.agent_id):
            try:
                root = self._instructions_root(frame.agent_id)
            except ValueError:
                return reply("invalid", reason="invalid agent id")
            receipt = disk_instructions.read_receipt(root)
            if receipt is None or not (root / disk_instructions.AGENTS_MD).is_file():
                return reply("no_receipt")
            try:
                current = await asyncio.to_thread(disk_instructions.collect, root)
            except (disk_instructions.SnapshotTooLarge, UnicodeDecodeError, OSError) as exc:
                return reply("error", reason=str(exc)[:500])
            if receipt.revision != frame.base_revision or current.digest() != receipt.digest:
                # The agent changed its instructions since the snapshot the
                # person edited; the next sync brings that change up first.
                return reply("conflict", base_revision=receipt.revision)
            try:
                await asyncio.to_thread(self._apply_instructions_change, root, frame, current)
            except (ValueError, OSError) as exc:
                return reply("invalid", reason=str(exc)[:500])
            try:
                updated = await asyncio.to_thread(disk_instructions.collect, root)
            except (disk_instructions.SnapshotTooLarge, UnicodeDecodeError, OSError) as exc:
                return reply("error", reason=str(exc)[:500])
            digest = updated.digest()
            # The server records this change from the reply; do not report
            # it a second time from the flush loop.
            self._instructions_pending[frame.agent_id] = (digest, time.monotonic())
            return reply(
                "ok", base_revision=receipt.revision, digest=digest,
                snapshot=self._snapshot_payload(updated),
            )

    def _apply_instructions_change(
        self,
        root: Path,
        frame: AgentInstructionsRequestFrame,
        current: disk_instructions.InstructionSnapshot,
    ) -> None:
        from anygarden.machine.agent_dir import validate_agent_file_path

        user_area = current.agents_md
        if frame.operation == "write_agents_md":
            user_area = frame.text or ""
        elif frame.operation == "replace":
            if frame.snapshot is None:
                raise ValueError("replace needs a snapshot")
            target = disk_instructions.InstructionSnapshot.of(
                frame.snapshot.agents_md, frame.snapshot.skills
            )
            disk_instructions.write_skills(root, target.skills)
            user_area = target.agents_md
        else:
            path = frame.path or ""
            validate_agent_file_path(path)
            if not path.startswith(f"{disk_instructions.SKILLS_DIR}/"):
                raise ValueError("only skills/ files are instructions")
            target_path = root / path
            skills_root = root / disk_instructions.SKILLS_DIR
            parent = target_path.parent
            while parent != root:
                if parent.is_symlink():
                    raise ValueError("skills path crosses a symlink")
                parent = parent.parent
            if frame.operation == "write_skill":
                target_path.parent.mkdir(parents=True, exist_ok=True)
                secure_chmod(target_path.parent, 0o700)
                safe_write_text(target_path, frame.text or "", mode=0o600)
            else:
                if target_path.is_file() or target_path.is_symlink():
                    target_path.unlink()
                directory = target_path.parent
                while directory != skills_root and directory.is_dir() and not any(directory.iterdir()):
                    directory.rmdir()
                    directory = directory.parent
        self._write_instructions_file(root, user_area)

    async def _flush_memory_updates(self) -> None:
        """Sync only active room notes; hashes/revisions advance after server ack."""
        import hashlib
        import time

        from anygarden.machine.protocol.frames import AgentMemoryUpdateFrame
        from anygarden.machine.room_memory import read_room_notes

        active_keys = set()
        for info in self._spawner.list_running():
            agent_id = info["agent_id"]
            manifest = self._manifest_store.load(agent_id)
            if (manifest is None or manifest.desired_state != "running"
                    or self._running_generations.get(agent_id) != manifest.generation):
                continue
            for room_id, snapshot in manifest.room_memories.items():
                key = (agent_id, room_id, manifest.generation)
                active_keys.add(key)
                if snapshot.ephemeral or key in self._memory_rejected:
                    continue
                try:
                    body = read_room_notes(self._spawner.get_agent_root(agent_id), room_id)
                except (OSError, ValueError, UnicodeError):
                    log.warning("room_memory_read_rejected", agent_id=agent_id, room_id=room_id)
                    continue
                digest = hashlib.sha256(body.encode()).hexdigest()
                baseline = hashlib.sha256(snapshot.memory_md.encode()).hexdigest()
                self._memory_last_hash.setdefault(key, baseline)
                pending = self._memory_pending.get(key)
                if pending is None:
                    if self._memory_last_hash[key] == digest:
                        continue
                    pending = {"base_revision": snapshot.revision, "digest": digest,
                               "body": body, "sent_at": 0.0}
                    self._memory_pending[key] = pending
                if time.monotonic() - pending["sent_at"] < REPORT_INTERVAL:
                    continue
                frame = AgentMemoryUpdateFrame(
                    agent_id=agent_id, room_id=room_id, generation=manifest.generation,
                    base_revision=pending["base_revision"], memory_md=pending["body"],
                )
                await self._send(frame.model_dump())
                pending["sent_at"] = time.monotonic()
                log.info("room_memory_update_sent", agent_id=agent_id, room_id=room_id,
                         generation=manifest.generation, base_revision=pending["base_revision"])
        for cache in (self._memory_last_hash, self._memory_pending):
            for key in set(cache) - active_keys:
                cache.pop(key, None)
        self._memory_rejected.intersection_update(active_keys)

    async def _flush_outbox_artifacts(self) -> None:
        """Detect new / changed files under each running agent's
        ``memory/outbox/`` and emit ``room_artifact_produced`` frames.
        A single UUID-named subdirectory selects the source room. Other
        directories and symlinks are never traversed.

        Mirrors :meth:`_flush_memory_updates` but the body is binary
        (base64'd on the wire) and the cache is keyed by filename
        because one agent can drop many artifacts in parallel.

        Skipped silently:
          - non-regular entries (unscoped subdirs, nested dirs, symlinks)
          - filenames that look path-traversal-y (``/`` or
            ``..``-anchored — shouldn't happen since we only
            ``listdir`` the outbox, but defence in depth)
          - files exceeding ``ARTIFACT_MAX_BYTES`` (just logged so
            the operator can spot oversize uploads)
          - MIME types outside ``ARTIFACT_ALLOWED_MIMES``

        Re-delivery is intentional after a daemon restart (the cache
        starts empty); the cluster's ``UniqueConstraint(room_id,
        sha256)`` makes that a server-side no-op.
        """
        import base64
        import hashlib
        import mimetypes
        from uuid import UUID

        for info in self._spawner.list_running():
            agent_id = info["agent_id"]
            try:
                agent_root = self._spawner.get_agent_root(agent_id)
            except AttributeError:
                # Stubbed spawner in tests — same skip rationale as
                # ``_flush_memory_updates``.
                continue
            outbox = agent_root / "memory" / "outbox"
            if not outbox.is_dir() or outbox.is_symlink():
                continue

            candidates: list[tuple[Path, str | None]] = []
            for entry in sorted(outbox.iterdir()):
                if entry.is_symlink():
                    continue
                if entry.is_dir():
                    try:
                        room_id = str(UUID(entry.name))
                    except ValueError:
                        continue
                    # Only canonical room UUIDs are directories. We never
                    # recurse beyond one level or accept arbitrary paths.
                    if room_id != entry.name:
                        continue
                    candidates.extend((child, room_id) for child in sorted(entry.iterdir()))
                else:
                    candidates.append((entry, None))

            for entry, room_id in candidates:
                if not entry.is_file() or entry.is_symlink():
                    continue
                name = entry.name
                if "/" in name or name in ("", ".", ".."):
                    continue
                cache_key = (agent_id, entry.relative_to(outbox).as_posix())
                try:
                    size = entry.stat().st_size
                except OSError:
                    continue
                if size > ARTIFACT_MAX_BYTES:
                    log.warning(
                        "outbox_too_large",
                        agent_id=agent_id,
                        filename=name,
                        size_bytes=size,
                        cap=ARTIFACT_MAX_BYTES,
                    )
                    continue
                mime, _ = mimetypes.guess_type(name)
                if mime not in ARTIFACT_ALLOWED_MIMES:
                    # Unknown / disallowed MIME — log once per file
                    # change. Use a sentinel hash entry so we don't
                    # spam the log on every report tick.
                    sentinel = f"unsupported:{mime}"
                    if self._artifact_last_hash.get(cache_key) != sentinel:
                        log.info(
                            "outbox_skipped_mime",
                            agent_id=agent_id,
                            filename=name,
                            mime=mime,
                        )
                        self._artifact_last_hash[cache_key] = sentinel
                    continue
                try:
                    raw = entry.read_bytes()
                except OSError as exc:
                    log.warning(
                        "outbox_read_failed",
                        agent_id=agent_id,
                        filename=name,
                        error=str(exc),
                    )
                    continue
                digest = hashlib.sha256(raw).hexdigest()
                if self._artifact_last_hash.get(cache_key) == digest:
                    continue
                self._artifact_last_hash[cache_key] = digest

                from anygarden.machine.protocol.frames import RoomArtifactProducedFrame

                frame = RoomArtifactProducedFrame(
                    agent_id=agent_id,
                    room_id=room_id,
                    filename=name,
                    mime=mime,
                    content_b64=base64.b64encode(raw).decode("ascii"),
                    sha256=digest,
                    size_bytes=size,
                )
                await self._send(frame.model_dump())
                log.info(
                    "outbox_artifact_synced",
                    agent_id=agent_id,
                    filename=name,
                    mime=mime,
                    size_bytes=size,
                )

    # ── Transitional state helpers (#219) ──────────────────────────────

    def _mark_transitional(self, agent_id: str, state: str) -> None:
        """Annotate *agent_id* with a transitional ``state`` and remember
        when the annotation was set so ``_prune_stale_transitional`` can
        reclaim it if the matching callback never arrives."""
        self._transitional_states[agent_id] = state
        self._transitional_set_at[agent_id] = time.time()

    def _clear_transitional(self, agent_id: str) -> None:
        """Drop both the state and the timestamp; safe if absent."""
        self._transitional_states.pop(agent_id, None)
        self._transitional_set_at.pop(agent_id, None)

    def _prune_stale_transitional(self, now: float) -> None:
        """Reclaim annotations stuck past ``TRANSITIONAL_LEAK_GRACE`` with
        no running process — belt-and-suspenders for missed callbacks."""
        running_ids = {info["agent_id"] for info in self._spawner.list_running()}
        stale = [
            aid
            for aid, ts in self._transitional_set_at.items()
            if aid not in running_ids and now - ts > TRANSITIONAL_LEAK_GRACE
        ]
        for aid in stale:
            log.warning(
                "transitional_leak_reclaimed",
                agent_id=aid,
                state=self._transitional_states.get(aid),
            )
            self._clear_transitional(aid)

    # ── Drain & rotate ─────────────────────────────────────────────────

    async def close_local_execution(self) -> None:
        """Fence new spawns, finish in-flight creation, then stop process trees."""
        self._draining = True
        for future in self._token_futures.values():
            if not future.done():
                future.cancel()
        pending = list(self._spawn_tasks)
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
        from anygarden.machine.proc_kill import is_group_alive

        groups = [agent.pid for agent in self._spawner._agents.values()]
        await self._campaign_evals.close()
        await self._spawner.drain()
        if self._spawn_failed_unconfirmed or any(is_group_alive(pid) for pid in groups):
            raise RuntimeError("Local agent process cleanup could not be confirmed")

    async def _handle_drain(self) -> None:
        """Handle drain command: stop accepting new agents and kill existing ones."""
        self._draining = True
        log.info("drain_started")
        await self._spawner.drain()

    async def _handle_rotate_token(self, frame: Any) -> None:
        """Handle rotate_token command: persist the new token and update memory."""
        new_token = frame.new_token
        try:
            save_token(new_token, path=self._token_path)
        except Exception as exc:
            log.error("rotate_token_save_failed", error=str(exc))
            return
        self.machine_token = new_token
        log.info("rotate_token_applied")

    async def _handle_self_update(self, frame: Any) -> None:
        """Handle self_update: reinstall anygarden, then exit for restart (#550).

        Reports ``updating`` first, runs the install off the event loop, and
        on success flags the daemon to exit (systemd restarts it on the new
        version — running agents are re-adopted per #451). On failure reports
        ``failed`` and keeps running the current version.
        """
        if not self.allow_self_update:
            await self._send(
                SelfUpdateResultFrame(
                    status="failed",
                    from_version=__version__,
                    to_version=frame.target_version,
                    error=(
                        "This machine is run by an AnyGarden node; "
                        "update that node to change its version."
                    ),
                ).model_dump()
            )
            return
        await self._send(
            SelfUpdateResultFrame(
                status="updating",
                from_version=__version__,
                to_version=frame.target_version,
            ).model_dump()
        )

        # pip install blocks; keep the event loop responsive.
        result = await asyncio.to_thread(run_update, frame.target_version)

        if not result.ok:
            await self._send(
                SelfUpdateResultFrame(
                    status="failed",
                    from_version=result.from_version,
                    to_version=result.to_version,
                    error=result.error,
                ).model_dump()
            )
            return

        log.info("self_update_success_exiting_for_restart", to=result.to_version)
        self._exit_requested = True
        # Break the serve loop so run() sees the exit flag and returns.
        if self._ws is not None:
            await self._ws.close()

    async def _handle_engine_check(self, frame: Any) -> None:
        """Report an engine's current (detected) vs latest (registry) version (#553).

        Versions are channel-normalized so the cluster can compare them
        directly. An unknown engine key is rejected via the registry allowlist.
        """
        engine = frame.engine
        lifecycle = get_lifecycle(engine)
        if lifecycle is None:
            await self._send(
                EngineCheckResultFrame(
                    engine=engine, error=f"unknown engine: {engine!r}"
                ).model_dump()
            )
            return

        detection = await detect_engines()
        detected = next((e for e in detection.engines if e.engine == engine), None)
        current_raw = detected.version if detected else None
        current = lifecycle.channel.normalize(current_raw) if current_raw else None
        latest_raw = await lifecycle.channel.latest_version(lifecycle.package)
        latest = lifecycle.channel.normalize(latest_raw) if latest_raw else None
        await self._send(
            EngineCheckResultFrame(
                engine=engine,
                current_version=current,
                latest_version=latest,
                auth=detected.auth if detected else None,
            ).model_dump()
        )

    async def _handle_engine_rescan(self) -> None:
        """Detect engines again and report the list (#902).

        Provisioning runs first so a Pi installed globally after start gets
        its managed copy, which is what detection looks for (#688).
        """
        await ensure_managed_pi()
        await self._report_engines()

    async def _report_engines(self) -> None:
        capabilities = _engine_capabilities(await detect_engines())
        await self._send(EnginesReportFrame(capabilities=capabilities).model_dump())

    async def _handle_engine_update(self, frame: Any) -> None:
        """Update an engine CLI, reporting updating→success/failed (#553).

        Unlike self_update the daemon does not restart — the engine binary is
        replaced in place and the next detect picks up the new version, so
        success is reported directly. Running agents keep their current
        process; respawn to adopt a new engine binary is a follow-up concern.
        """
        engine = frame.engine
        await self._send(
            EngineUpdateResultFrame(engine=engine, status="updating").model_dump()
        )
        # Install blocks; keep the event loop responsive.
        result = await asyncio.to_thread(run_engine_update, engine)
        status = "success" if result.ok else "failed"
        await self._send(
            EngineUpdateResultFrame(
                engine=engine, status=status, error=result.error
            ).model_dump()
        )

    # ── Room shared file handlers (#246) ───────────────────────────────

    def _shared_file_path(
        self,
        agent_root: Path,
        *,
        agent_id: str,
        room_id: str | None,
        storage_name: str,
        create: bool,
    ) -> Path | None:
        """Resolve a safe room-scoped path, including sole-room legacy frames."""
        from uuid import UUID

        if room_id is None:
            manifest = self._manifest_store.load(agent_id)
            rooms = list(dict.fromkeys(manifest.rooms)) if manifest is not None else []
            if len(rooms) != 1:
                log.warning("shared_file_ambiguous_room", agent_id=agent_id)
                return None
            room_id = rooms[0]
        try:
            canonical_room_id = str(UUID(room_id))
        except (ValueError, TypeError, AttributeError):
            return None
        if canonical_room_id != room_id:
            return None
        if (
            "/" in storage_name
            or "\\" in storage_name
            or storage_name in ("", ".", "..")
            or "\x00" in storage_name
        ):
            log.warning("shared_file_path_rejected", agent_id=agent_id)
            return None

        directory = agent_root
        for component in ("memory", "shared", room_id):
            directory = directory / component
            if directory.is_symlink() or (directory.exists() and not directory.is_dir()):
                log.warning("shared_file_symlink_rejected", agent_id=agent_id)
                return None
            if create:
                directory.mkdir(exist_ok=True)
                secure_chmod(directory, 0o700)
            elif not directory.is_dir():
                return None
        target = directory / storage_name
        if target.is_symlink():
            log.warning("shared_file_symlink_rejected", agent_id=agent_id)
            return None
        return target

    async def _handle_agent_memory_shared_file_write(
        self, frame: AgentMemorySharedFileWriteFrame
    ) -> None:
        """Materialize a room-shared file under
        ``<agent_root>/memory/shared/<room_id>/<storage_name>``.

        Idempotent by design — if the on-disk file already matches
        ``frame.content_sha256`` the write is skipped so backfill /
        reconnect storms don't churn the filesystem.
        """
        import hashlib

        try:
            agent_root = self._spawner.get_agent_root(frame.agent_id)
        except (AttributeError, KeyError):
            # Unknown agent (stopped, not yet spawned, or a test stub
            # without the accessor) — drop silently; the server will
            # re-deliver once the agent is back.
            return

        target = self._shared_file_path(
            agent_root,
            agent_id=frame.agent_id,
            room_id=frame.room_id,
            storage_name=frame.storage_name,
            create=True,
        )
        if target is None:
            return

        if target.exists():
            existing = hashlib.sha256(target.read_bytes()).hexdigest()
            if existing == frame.content_sha256:
                return

        safe_write_text(target, frame.content, mode=0o600)
        log.info(
            "shared_file_written",
            agent_id=frame.agent_id,
            storage_name=frame.storage_name,
        )

    async def _handle_agent_memory_shared_file_delete(
        self, frame: AgentMemorySharedFileDeleteFrame
    ) -> None:
        """Remove a room-shared file if present. No-op when absent so
        redundant delete frames are safe to re-issue."""
        try:
            agent_root = self._spawner.get_agent_root(frame.agent_id)
        except (AttributeError, KeyError):
            return

        target = self._shared_file_path(
            agent_root,
            agent_id=frame.agent_id,
            room_id=frame.room_id,
            storage_name=frame.storage_name,
            create=False,
        )
        if target is None:
            return
        target.unlink(missing_ok=True)

    # ── WebSocket send ─────────────────────────────────────────────────

    async def _send(self, data: dict) -> None:
        """Send a JSON frame over the WebSocket."""
        if self._ws is None:
            log.warning("send_no_ws", frame_type=data.get("type"))
            return
        try:
            await self._ws.send(json.dumps(data))
        except Exception as exc:
            log.error("send_error", error=str(exc), frame_type=data.get("type"))


def _transfer_client():
    import httpx

    return httpx.Client(timeout=httpx.Timeout(30.0, read=300.0, write=300.0))


def run_workspace_transfer(
    agents_root: Path,
    frame: WorkspaceTransferRequestFrame,
    url: str,
    running: dict,
    client_factory=_transfer_client,
) -> dict:
    """#914/#915 — perform one work-file transfer; return result fields."""
    import tempfile

    import httpx

    headers = {"Authorization": f"Ticket {frame.ticket_token}"}
    chunk = workspace_transfer.CHUNK_BYTES
    needs_http = frame.operation in {"send", "receive", "archive", "import"}
    if needs_http and not frame.ticket_token:
        return {"status": "blocked"}
    client = client_factory() if needs_http else None

    def upload(stream, length: int) -> None:
        response = client.put(
            url,
            content=iter(lambda: stream.read(chunk), b""),
            headers={**headers, "Content-Length": str(length)},
        )
        if response.status_code == 413:
            raise workspace_transfer.TransferError("too_large")
        response.raise_for_status()

    try:
        if frame.operation in {"import", "discard_import"}:
            return _import_workspace(agents_root, frame, client, url, headers)
        with workspace_transfer.open_workspace(
            agents_root, frame.agent_id, frame.generation,
            edit_token=frame.edit_token if frame.operation == "receive" else None,
            **running,
        ) as workspace_fd:
            if frame.operation == "measure":
                summary = workspace_transfer.measure(
                    workspace_fd, frame.path, exclude_memory=frame.exclude_memory
                )
                return {"status": "ready", "size": summary.bytes, "files": summary.files}
            if frame.operation == "send":
                with workspace_transfer.open_for_send(
                    workspace_fd, frame.path, max_bytes=frame.max_bytes
                ) as (stream, size):
                    upload(stream, size)
                return {"status": "ready", "size": size, "files": 1}
            if frame.operation == "archive":
                with tempfile.TemporaryFile() as archive:
                    summary = workspace_transfer.build_archive(
                        workspace_fd, frame.path, archive,
                        max_entries=frame.max_entries or 10_000,
                        max_bytes=frame.max_bytes,
                        exclude_memory=frame.exclude_memory,
                    )
                    length = archive.tell()
                    archive.seek(0)
                    upload(archive, length)
                return {"status": "ready", "size": length, "files": summary.files}
            if frame.size is None or frame.sha256 is None:
                return {"status": "blocked"}
            with client.stream("GET", url, headers=headers) as response:
                response.raise_for_status()
                workspace_transfer.receive_into(
                    workspace_fd, frame.path, response.iter_bytes(chunk),
                    size=frame.size, sha256=frame.sha256,
                )
            return {"status": "ready", "size": frame.size, "files": 1}
    except workspace_transfer.TransferError as exc:
        return {"status": exc.status}
    except httpx.HTTPError as exc:
        log.warning("workspace_transfer_http_failed", agent_id=frame.agent_id, error=str(exc))
        return {"status": "failed"}
    finally:
        if client is not None:
            client.close()


def _import_workspace(agents_root: Path, frame: WorkspaceTransferRequestFrame, client, url: str, headers: dict) -> dict:
    """#915 — store (or drop) work files moved from another machine.

    The zip is unpacked by the materializer on the next start; here it is
    only downloaded, checked and compared with what already exists.
    """
    import hashlib
    import zipfile

    from anygarden.machine import workspace_import
    from anygarden.machine.agent_dir import AgentFilePathError, validate_agent_id
    from anygarden.machine.safefs import secure_chmod

    try:
        validate_agent_id(frame.agent_id)
    except AgentFilePathError:
        return {"status": "blocked"}
    agent_root = agents_root / frame.agent_id
    target = workspace_import.import_zip_path(agent_root)
    if frame.operation == "discard_import":
        target.unlink(missing_ok=True)
        return {"status": "ready"}
    if frame.size is None or frame.sha256 is None:
        return {"status": "blocked"}
    for directory in (agents_root, agent_root, target.parent):
        if directory.is_symlink():
            return {"status": "blocked"}
        directory.mkdir(mode=0o700, exist_ok=True)
    secure_chmod(target.parent, 0o700)
    partial = target.with_name(f"incoming-{frame.request_id}.zip")
    digest = hashlib.sha256()
    size = 0
    try:
        with client.stream("GET", url, headers=headers) as response, open(partial, "xb") as out:
            response.raise_for_status()
            for piece in response.iter_bytes(workspace_transfer.CHUNK_BYTES):
                size += len(piece)
                if size > frame.size:
                    return {"status": "too_large"}
                digest.update(piece)
                out.write(piece)
        if size != frame.size or digest.hexdigest() != frame.sha256:
            return {"status": "blocked"}
        with zipfile.ZipFile(partial) as archive:
            files = sum(1 for info in archive.infolist() if not info.is_dir())
        os.replace(partial, target)
    except zipfile.BadZipFile:
        return {"status": "blocked"}
    finally:
        partial.unlink(missing_ok=True)
    skipped: list[str] = []
    work = agent_root / (frame.work_dir or ".")
    if work.is_dir() and not work.is_symlink():
        try:
            with workspace_import.open_target(work) as fd:
                skipped = workspace_import.conflicts(target, fd)
        except workspace_import.ImportRefused:
            target.unlink(missing_ok=True)
            return {"status": "blocked"}
    return {"status": "ready", "size": size, "files": files, "skipped": skipped[:50]}
