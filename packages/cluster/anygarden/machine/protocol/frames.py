"""Pydantic frame models for Machine <-> Server WebSocket protocol.

This module implements a declarative desired-state protocol replacing the
older imperative spawn_agent/kill_agent commands.
"""

from __future__ import annotations

from typing import Literal, Union
from uuid import UUID

from pydantic import BaseModel, Field, field_validator, model_validator

from anygarden.machine.managed_workspace import WorkspaceSnapshot

# ── Server -> Machine frames ──────────────────────────────────────────


class RoomMemorySnapshot(BaseModel):
    room_id: str
    memory_md: str = Field(max_length=262144)
    revision: int = Field(ge=0, strict=True)
    session_epoch: int = Field(ge=0, strict=True)
    generation: int = Field(ge=0, strict=True)
    scope_version: Literal["room-memory-v1"] = "room-memory-v1"
    ephemeral: bool = False

    @field_validator("memory_md")
    @classmethod
    def bounded_body(cls, value):
        if len(value.encode("utf-8")) > 262144:
            raise ValueError("room memory exceeds 256 KiB")
        return value

    @field_validator("room_id")
    @classmethod
    def canonical_room(cls, value):
        if str(UUID(value)) != value:
            raise ValueError("noncanonical room memory scope")
        return value


class AgentMemoryUpdateAckFrame(BaseModel):
    type: Literal["agent_memory_update_ack"] = "agent_memory_update_ack"
    agent_id: str
    room_id: str
    generation: int = Field(ge=0)
    base_revision: int = Field(ge=0)
    status: Literal["accepted", "conflict", "rejected"]
    code: str | None = None
    room_memory: RoomMemorySnapshot | None = None


class InstructionSnapshotPayload(BaseModel):
    """#908 — the user area of AGENTS.md and the text files under skills/."""

    agents_md: str = Field(default="", max_length=655360)
    skills: dict[str, str] = Field(default_factory=dict)


class AgentInstructionsAckFrame(BaseModel):
    """#908 — server answer to a disk instructions snapshot.

    ``accepted`` records ``revision``/``digest`` as the synced state.
    ``rejected`` carries the server snapshot, which the machine installs
    after archiving its local copy.
    """

    type: Literal["agent_instructions_ack"] = "agent_instructions_ack"
    agent_id: str
    status: Literal["accepted", "rejected"]
    revision: int = Field(ge=0)
    digest: str = Field(max_length=64)
    snapshot: InstructionSnapshotPayload | None = None


class AgentInstructionsRequestFrame(BaseModel):
    """#908 — server asks the machine to change the instructions on disk.

    ``base_revision`` is the server snapshot the change was made against;
    the machine refuses (``conflict``) when its disk has moved on.
    """

    type: Literal["agent_instructions_request"] = "agent_instructions_request"
    request_id: str = Field(min_length=1, max_length=64)
    agent_id: str = Field(min_length=1, max_length=64)
    base_revision: int = Field(ge=0)
    operation: Literal["write_agents_md", "write_skill", "delete_skill", "replace"]
    path: str | None = Field(default=None, max_length=512)
    text: str | None = Field(default=None, max_length=655360)
    snapshot: InstructionSnapshotPayload | None = None


class AgentRoomMemorySnapshotFrame(BaseModel):
    type: Literal["agent_room_memory_snapshot"] = "agent_room_memory_snapshot"
    agent_id: str
    generation: int = Field(ge=0)
    room_memory: RoomMemorySnapshot


class SyncDesiredStateFrame(BaseModel):
    """Server declares the desired state for a single agent.

    The machine reconciles its actual state toward the desired state:
    - desired_state="running" → ensure agent process is running
    - desired_state="stopped" → ensure agent process is not running

    Includes all configuration needed to start/restart the agent.
    """

    type: Literal["sync_desired_state"] = "sync_desired_state"
    agent_id: str
    desired_state: Literal["running", "stopped"]
    generation: int

    # Agent configuration (only relevant when desired_state="running")
    engine: str = ""
    name: str = ""
    profile_yaml: str = ""
    rooms: list[str] = Field(default_factory=list)

    # Per-agent directory manifest
    agents_md: str | None = None
    files: dict[str, str] = Field(default_factory=dict)
    # #908 — server revision of the instructions snapshot (``agents_md`` and
    # the ``skills/`` entries of ``files``). Set only for machines that
    # advertise ``agent_instructions_disk_v1``: their disk is the source of
    # truth and the snapshot only seeds or restores it. None keeps the
    # pre-#908 behaviour where ``agents_md`` overwrites AGENTS.md.
    instructions_revision: int | None = Field(default=None, ge=0)
    engine_secrets: dict[str, str] = Field(default_factory=dict)
    # Durable fail-closed marker; configuration and credentials remain stdin-only.
    endpoint_configured: bool = False
    pi_auth_configured: bool = False

    # Issue #237 — per-agent long-term memory scratchpad (markdown).
    # The cluster ships the DB snapshot here and the machine materializes
    # it into ``<agent_dir>/memory/notes.md``. Default None preserves
    # pre-#237 compatibility — older servers simply omit the field.
    memory_md: str | None = None
    room_memories: dict[str, RoomMemorySnapshot] = Field(default_factory=dict)

    @model_validator(mode="after")
    def valid_memory_scopes(self):
        for room_id, snapshot in self.room_memories.items():
            if room_id not in self.rooms or snapshot.room_id != room_id:
                raise ValueError("room memory is not in assigned rooms")
            if snapshot.generation != self.generation:
                raise ValueError("room memory generation mismatch")
        return self

    # Per-agent reasoning effort (low/medium/high/etc — engine-dependent)
    reasoning_effort: str | None = None

    # Per-agent engine model (e.g. "gpt-5.4-mini"). None = adapter default.
    model: str | None = None
    provider: str | None = None

    # Issue #309 — semantic permission tier ("restricted" |
    # "standard" | "trusted"). The machine spawner exports this as
    # ``ANYGARDEN_AGENT_PERMISSION_LEVEL`` in the agent process env;
    # each engine adapter resolves it into its native dial. None
    # means the adapter's "standard" mapping is used (= current
    # hardcoded behaviour pre-#309).
    permission_level: str | None = None

    # Issue #493 — per-agent turn timeout (seconds). The machine spawner
    # exports this as ``ANYGARDEN_AGENT_TURN_TIMEOUT_SEC`` in the agent
    # process env; the engine adapters resolve it (deriving the ping /
    # supervisor deadlines). None = global env / hardcoded default.
    turn_timeout_sec: int | None = None

    # Issue #277 — bearer token for the anygarden self-MCP entry the
    # cluster baked into ``files`` (``.codex/config.toml`` references
    # this via ``bearer_token_env_var``). Machine spawner exposes the
    # value as ``ANYGARDEN_AGENT_TOKEN`` in the agent process env.
    # ``None`` means no self-MCP entry was registered (e.g. the
    # cluster's ``cluster_external_url`` is unset).
    anygarden_mcp_token: str | None = None

    # Phase 5 workspace-attachment lease. Contains opaque identifiers and
    # policy hashes only; raw host paths are forbidden on this wire. The
    # current daemon advertises no execution-root capability, so a non-null
    # value is fail-closed by the spawner until a future adapter implements
    # OS-enforced roots plus signed audit receipts.
    workspace_attachment: dict[str, str | int] | None = None

    # Restart policy
    # ``restart_anywhere`` stays accepted for older servers (#907).
    restart_policy: Literal["stop", "restart_on_same_machine", "restart_anywhere"] = (
        "restart_on_same_machine"
    )
    max_restarts: int = 3
    restart_window_seconds: int = 300


class SyncBatchFrame(BaseModel):
    """Server syncs desired state for multiple agents in a single frame.

    When ``is_full_snapshot`` is True (the historical and default
    behaviour) the batch represents the complete list of agents the
    server wants placed on this machine. Agents running locally but
    missing from the batch are treated as orphans and stopped.

    When ``is_full_snapshot`` is False, the batch is a targeted
    update: the machine reconciles only the agents listed and does
    **not** kill anything absent. This mode exists for #185 — a
    server-side bug (failed query, empty filter) that sends an empty
    batch would otherwise mass-kill every local agent.

    Default remains True so pre-#185 servers that omit the flag
    retain full-snapshot semantics; mixed-version rollouts are safe
    in either order.
    """

    type: Literal["sync_batch"] = "sync_batch"
    agents: list[SyncDesiredStateFrame] = Field(default_factory=list)
    is_full_snapshot: bool = True


class TokenGrantFrame(BaseModel):
    """Server grants an authentication token to an agent.

    Sent in response to a TokenRequestFrame from the machine.
    """

    type: Literal["token_grant"] = "token_grant"
    agent_id: str
    agent_token: str
    request_id: str | None = None

    @field_validator("request_id")
    @classmethod
    def canonical_request(cls, value):
        if value is not None and str(UUID(value)) != value:
            raise ValueError("noncanonical token request ID")
        return value


class DrainFrame(BaseModel):
    """Server instructs machine to drain (stop accepting new agents)."""

    type: Literal["drain"] = "drain"


class PingFrame(BaseModel):
    """Server ping for keepalive."""

    type: Literal["ping"] = "ping"


class RotateTokenFrame(BaseModel):
    """Server pushes a new machine token after rotation.

    Sent before the server forcibly disconnects the daemon. The daemon
    persists the new token to ``~/.anygarden/machine.token`` and uses it
    on the next reconnection.
    """

    type: Literal["rotate_token"] = "rotate_token"
    new_token: str


class AgentMemorySharedFileWriteFrame(BaseModel):
    """Server pushes a room-shared file into an agent's
    ``memory/shared/<room_id>/`` directory (#246).

    Room shared files are copy-distributed to every participating
    agent (see plan §3, decision 1). The server is the source of
    truth — the machine only materializes these files and never
    sync-backs their contents, which is why this flow lives in a
    dedicated frame instead of piggybacking on the bidirectional
    ``AgentMemoryUpdateFrame`` path for ``notes.md``.

    ``content_sha256`` lets the machine skip the write when the
    existing file already matches, making re-delivery (backfill on
    reconnect, room rejoin) idempotent and cheap.
    """

    type: Literal["agent_memory_shared_file_write"] = "agent_memory_shared_file_write"
    agent_id: str
    room_id: str | None = None
    storage_name: str
    content: str
    content_sha256: str


class AgentMemorySharedFileDeleteFrame(BaseModel):
    """Server removes a room-shared file from an agent's
    ``memory/shared/<room_id>/`` directory (#246).

    Sent when a file is deleted from the room or when an agent is
    removed from the room. The handler is a no-op if the file is
    already absent — delete frames are expected to be idempotent so
    we can re-issue them freely during reconciliation.
    """

    type: Literal["agent_memory_shared_file_delete"] = "agent_memory_shared_file_delete"
    agent_id: str
    room_id: str | None = None
    storage_name: str


class SelfUpdateFrame(BaseModel):
    """Server tells the daemon to update itself (#550).

    The daemon reinstalls the fixed ``anygarden`` distribution
    (never a server-supplied name) into its owned venv, then exits so
    systemd restarts on the new version. ``target_version`` is optional
    (default: latest) and is PEP 440-validated by the updater before use.
    """

    type: Literal["self_update"] = "self_update"
    target_version: str | None = None


class EngineCheckFrame(BaseModel):
    """Server asks the daemon to report an engine's current vs latest version (#553)."""

    type: Literal["engine_check"] = "engine_check"
    engine: str


class EngineRescanFrame(BaseModel):
    """Server asks the daemon to detect its engines again (#902).

    Lets an engine installed after the daemon started show up without a
    restart. The daemon answers with an ``engines_report``.
    """

    type: Literal["engine_rescan"] = "engine_rescan"


class EngineUpdateFrame(BaseModel):
    """Server asks the daemon to update an engine CLI to its latest version (#553).

    Only the engine key is sent; the daemon resolves it to a package via its
    own registry allowlist (never a server-supplied package name).
    """

    type: Literal["engine_update"] = "engine_update"
    engine: str


class WorkspaceAttachRequestFrame(BaseModel):
    """Ask the machine to verify one local registration + consent."""

    type: Literal["workspace_attach_request"] = "workspace_attach_request"
    attachment_id: str
    workspace_id: str
    agent_id: str
    room_id: str
    participant_id: str
    epoch: int
    mode: Literal["read", "write"]
    fingerprint: str
    allowlist_hash: str
    policy_hash: str
    expires_at: str
    consent_proof: str


class WorkspaceRevokeFrame(BaseModel):
    """Immediately stop the attached process and acknowledge the epoch."""

    type: Literal["workspace_revoke"] = "workspace_revoke"
    attachment_id: str
    agent_id: str
    epoch: int


class ManagedWorkspaceRequestFrame(BaseModel):
    type: Literal["managed_workspace_request"] = "managed_workspace_request"
    request_id: str = Field(min_length=1, max_length=64)
    agent_id: str = Field(min_length=1, max_length=64)
    generation: int = Field(ge=0)
    operation: Literal[
        "list", "read", "fetch", "mkdir", "upload", "write", "delete", "rename"
    ] = "list"
    path: str = Field(default="", max_length=1024)
    new_name: str | None = Field(default=None, max_length=255)
    cursor: str | None = Field(default=None, max_length=255)
    edit_token: str | None = Field(default=None, min_length=64, max_length=64)
    content_base64: str | None = Field(default=None, max_length=1398104)
    text: str | None = Field(default=None, max_length=65536)
    expected_sha256: str | None = Field(default=None, max_length=64)


class ManagedWorkspaceResultFrame(BaseModel):
    type: Literal["managed_workspace_result"] = "managed_workspace_result"
    request_id: str = Field(min_length=1, max_length=64)
    agent_id: str = Field(min_length=1, max_length=64)
    generation: int = Field(ge=0)
    snapshot: WorkspaceSnapshot


class WorkspaceTransferRequestFrame(BaseModel):
    """#914 — move one work file (or a folder zip) over HTTP.

    ``send``/``archive``: the machine PUTs the bytes to
    ``{server}/api/v1/machine-transfers/{ticket_id}``. ``receive``: it GETs
    them from there and creates ``path`` if ``size`` and ``sha256`` match.
    The ticket token goes back in ``Authorization: Ticket <token>``.
    """

    type: Literal["workspace_transfer_request"] = "workspace_transfer_request"
    request_id: str = Field(min_length=1, max_length=64)
    agent_id: str = Field(min_length=1, max_length=64)
    generation: int = Field(ge=0)
    # #915 — ``measure`` previews a move, ``import`` stores the moved zip
    # for the next start and ``discard_import`` drops it.
    operation: Literal["send", "receive", "archive", "measure", "import", "discard_import"]
    path: str = Field(default="", max_length=1024)
    ticket_id: str | None = Field(default=None, min_length=1, max_length=64)
    ticket_token: str | None = Field(default=None, min_length=16, max_length=128)
    work_dir: Literal[".", "workspace"] | None = None
    max_bytes: int = Field(gt=0)
    max_entries: int | None = Field(default=None, gt=0)
    edit_token: str | None = Field(default=None, min_length=64, max_length=64)
    size: int | None = Field(default=None, ge=0)
    sha256: str | None = Field(default=None, min_length=64, max_length=64)
    exclude_memory: bool = False


class WorkspaceTransferResultFrame(BaseModel):
    """#914 — outcome of :class:`WorkspaceTransferRequestFrame`."""

    type: Literal["workspace_transfer_result"] = "workspace_transfer_result"
    request_id: str = Field(min_length=1, max_length=64)
    agent_id: str = Field(min_length=1, max_length=64)
    status: str = Field(max_length=32)
    size: int | None = Field(default=None, ge=0)
    files: int | None = Field(default=None, ge=0)
    # #915 — moved names that already exist on the new machine (first 50).
    skipped: list[str] = Field(default_factory=list, max_length=50)


class CampaignEvalRequestFrame(BaseModel):
    """#930 — run a campaign's evaluator in an agent's workspace.

    The machine acknowledges at once (``campaign_eval_ack``) and reports
    ``campaign_eval_result`` when the job ends. ``job_id`` is stable per
    attempt, so a re-request after a disconnect or restart is idempotent.
    """

    type: Literal["campaign_eval_request"] = "campaign_eval_request"
    request_id: str = Field(min_length=1, max_length=64)
    job_id: str = Field(min_length=1, max_length=64)
    agent_id: str = Field(min_length=1, max_length=64)
    cwd: str = Field(default=".", max_length=1024)
    command: str = Field(min_length=1, max_length=8192)
    timeout_sec: int = Field(ge=1, le=6 * 3600)
    pin_paths: list[str] = Field(default_factory=list, max_length=100)
    expected_pins: dict[str, str] | None = None
    score_key: str = Field(default="score", min_length=1, max_length=120)


ServerFrame = Union[
    CampaignEvalRequestFrame,
    WorkspaceTransferRequestFrame,
    AgentInstructionsAckFrame,
    AgentInstructionsRequestFrame,
    AgentMemoryUpdateAckFrame,
    AgentRoomMemorySnapshotFrame,
    ManagedWorkspaceRequestFrame,
    SyncDesiredStateFrame,
    SyncBatchFrame,
    TokenGrantFrame,
    DrainFrame,
    PingFrame,
    RotateTokenFrame,
    AgentMemorySharedFileWriteFrame,
    AgentMemorySharedFileDeleteFrame,
    SelfUpdateFrame,
    EngineCheckFrame,
    EngineRescanFrame,
    EngineUpdateFrame,
    WorkspaceAttachRequestFrame,
    WorkspaceRevokeFrame,
]


# ── Machine -> Server frames ─────────────────────────────────────────


class SystemInfo(BaseModel):
    """Static system info the daemon detects once and reports on register.

    Issue #523 — surfaced in the admin machine detail view. All fields are
    best-effort: a collection failure lands as the default (empty / 0 / None)
    rather than blocking registration.
    """

    hostname: str = ""
    lan_ip: str | None = None
    os_platform: str = ""
    cpu_cores: int = 0
    memory_gb: float = 0.0


class RegisterFrame(BaseModel):
    """Machine registers itself with the server on connect."""

    type: Literal["register"] = "register"
    machine_id: str
    capabilities: list[dict] = Field(default_factory=list)
    labels: dict = Field(default_factory=dict)
    # Static system info (issue #523). Optional for backward compat with
    # older daemons that don't send it.
    system_info: SystemInfo | None = None
    # #546 — the daemon's own package version, persisted as
    # ``machine.daemon_version`` for the admin UI. Optional for backward
    # compat with older daemons that predate this field.
    daemon_version: str | None = None
    # Non-engine protocol features are separate from detected engine
    # capabilities so an old daemon cannot accidentally satisfy a workspace
    # enforcement gate by reporting an engine with a similar name.
    control_capabilities: list[str] = Field(default_factory=list)
    # Redacted machine-local registrations. Every entry contains only opaque
    # ID, label, fingerprints/hashes, policy ceiling and expiry — never path.
    workspace_catalog: list[dict[str, str]] = Field(default_factory=list)
    # Ed25519 public key enrolled on the authenticated machine channel.
    # The private key never leaves the machine.
    workspace_signing_public_key: str | None = None


class AgentActual(BaseModel):
    """Snapshot of a single agent's current state on this machine."""

    agent_id: str
    actual_state: Literal["running", "stopped", "crashed", "starting", "stopping"]
    pid: int | None = None
    engine: str = ""
    generation: int = 0
    uptime_seconds: int = 0
    last_crash_reason: str | None = None


class ReportActualStateFrame(BaseModel):
    """Machine reports the actual state of all agents it manages.

    Sent periodically or in response to a SyncBatchFrame to let the server
    reconcile desired vs actual state.
    """

    type: Literal["report_actual_state"] = "report_actual_state"
    agents: list[AgentActual] = Field(default_factory=list)


class TokenRequestFrame(BaseModel):
    """Machine requests authentication tokens for one or more agents.

    The server responds with TokenGrantFrame(s) for each requested agent.
    """

    type: Literal["token_request"] = "token_request"
    agent_ids: list[str] = Field(default_factory=list)
    request_id: str | None = None

    @field_validator("request_id")
    @classmethod
    def canonical_request(cls, value):
        if value is not None and str(UUID(value)) != value:
            raise ValueError("noncanonical token request ID")
        return value


class RequestReplacementFrame(BaseModel):
    """Machine gave up on keeping an agent running (its restarts are used up).

    The server stops the agent where it is and shows why (#907). The name dates
    from when the server then moved it to another machine.
    """

    type: Literal["request_replacement"] = "request_replacement"
    agent_id: str
    reason: str = ""
    generation: int | None = None


class AgentMemoryUpdateFrame(BaseModel):
    """Machine reports that an agent's ``memory/notes.md`` changed.

    #237 — the file is the runtime truth; the cluster stores a snapshot
    in ``agents.memory_md`` so the memory survives restart / machine
    move. The machine watches the file (mtime/hash) and sends this
    frame on change + graceful shutdown. Cluster-side handler is
    idempotent: it simply overwrites the DB column.
    """

    type: Literal["agent_memory_update"] = "agent_memory_update"
    agent_id: str
    room_id: str
    generation: int = Field(ge=0)
    base_revision: int = Field(ge=0)
    memory_md: str


class AgentInstructionsUpdateFrame(BaseModel):
    """#908 — the instructions on disk changed (agent or person edited them).

    ``base_revision`` is the server revision the disk was last synced with;
    the server accepts the snapshot only on top of that revision.
    """

    type: Literal["agent_instructions_update"] = "agent_instructions_update"
    agent_id: str
    generation: int = Field(ge=0)
    base_revision: int = Field(ge=0)
    digest: str = Field(max_length=64)
    snapshot: InstructionSnapshotPayload


class AgentInstructionsResultFrame(BaseModel):
    """#908 — reply to :class:`AgentInstructionsRequestFrame`."""

    type: Literal["agent_instructions_result"] = "agent_instructions_result"
    request_id: str = Field(min_length=1, max_length=64)
    agent_id: str = Field(min_length=1, max_length=64)
    status: Literal["ok", "conflict", "no_receipt", "invalid", "error"]
    base_revision: int | None = Field(default=None, ge=0)
    digest: str | None = Field(default=None, max_length=64)
    snapshot: InstructionSnapshotPayload | None = None
    reason: str | None = Field(default=None, max_length=500)


class RoomArtifactProducedFrame(BaseModel):
    """Machine ships a file the agent dropped under
    ``<agent_root>/memory/outbox/`` to the cluster (#290 Phase B).

    Polling lives next to ``_flush_memory_updates`` in the daemon; the
    sha256 cache short-circuits unchanged files so reconnect / restart
    storms don't churn the wire. Files under ``outbox/<room_id>/`` carry
    that source room. The cluster validates membership and publishes only
    within that project. Legacy root files omit ``room_id`` and are
    rejected when the agent serves multiple projects or unrelated DMs.

    ``content_b64`` carries the bytes verbatim (binary mime is
    permitted — image/png is the headline use case). The 768 KiB raw
    cap keeps the WebSocket frame under the 1 MiB envelope after
    base64 inflation; daemons skip larger files instead of trying to
    chunk them — the HTTP upstream channel is a follow-up issue.
    """

    type: Literal["room_artifact_produced"] = "room_artifact_produced"
    agent_id: str
    room_id: str | None = None
    filename: str
    mime: str
    content_b64: str
    sha256: str
    size_bytes: int


class SelfUpdateResultFrame(BaseModel):
    """Daemon reports the outcome of a ``self_update`` (#550).

    ``updating`` is sent just before the install/restart; ``failed`` is
    sent if the install could not complete. Success is not reported here —
    the daemon exits on success and the server infers it from the new
    ``daemon_version`` on the subsequent ``register``.
    """

    type: Literal["self_update_result"] = "self_update_result"
    status: Literal["updating", "failed"]
    from_version: str
    to_version: str | None = None
    error: str | None = None


class EngineCheckResultFrame(BaseModel):
    """Daemon reports an engine's current vs latest version (#553).

    Versions are channel-normalized so the cluster can compare them directly.
    A field is ``None`` when detection or the registry lookup failed.
    """

    type: Literal["engine_check_result"] = "engine_check_result"
    engine: str
    current_version: str | None = None
    latest_version: str | None = None
    error: str | None = None
    # #715 — codex-cli login status (chatgpt/api_key/other/none/unknown);
    # ``None`` for engines without one and from older daemons.
    auth: str | None = None


class EnginesReportFrame(BaseModel):
    """Daemon reports its freshly detected engines (#902).

    ``capabilities`` has the same shape as ``RegisterFrame.capabilities`` and
    replaces the machine's stored engine list.
    """

    type: Literal["engines_report"] = "engines_report"
    capabilities: list[dict] = Field(default_factory=list)


class EngineUpdateResultFrame(BaseModel):
    """Daemon reports the outcome of an ``engine_update`` (#553).

    ``updating`` is sent before install; ``success``/``failed`` after. Unlike
    the daemon self-update, an engine update does not restart the daemon, so
    success is reported here directly (the next detect refreshes the stored
    engine version).
    """

    type: Literal["engine_update_result"] = "engine_update_result"
    engine: str
    status: Literal["updating", "success", "failed"]
    error: str | None = None


class WorkspaceAttachReceiptFrame(BaseModel):
    """Machine-side verification result; never carries the canonical path."""

    type: Literal["workspace_attach_receipt"] = "workspace_attach_receipt"
    attachment_id: str
    workspace_id: str
    agent_id: str
    epoch: int
    status: Literal["verified", "denied"]
    reason: str
    label: str | None = None
    fingerprint: str | None = None
    allowlist_hash: str | None = None
    capabilities: list[str] = Field(default_factory=list)
    signature: str | None = None


class WorkspaceRevokeReceiptFrame(BaseModel):
    type: Literal["workspace_revoke_receipt"] = "workspace_revoke_receipt"
    attachment_id: str
    agent_id: str
    epoch: int
    status: Literal["stopped", "not_running", "failed"]
    reason: str | None = None
    signature: str | None = None


class CampaignEvalAckFrame(BaseModel):
    """#930 — the machine took (or refused) a campaign evaluation job."""

    type: Literal["campaign_eval_ack"] = "campaign_eval_ack"
    request_id: str = Field(min_length=1, max_length=64)
    job_id: str = Field(min_length=1, max_length=64)
    accepted: bool
    reason: str | None = Field(default=None, max_length=64)


class CampaignEvalResultFrame(BaseModel):
    """#930 — outcome of a campaign evaluation job."""

    type: Literal["campaign_eval_result"] = "campaign_eval_result"
    job_id: str = Field(min_length=1, max_length=64)
    agent_id: str = Field(min_length=1, max_length=64)
    status: Literal["ok", "failed", "invalid", "timed_out"]
    exit_code: int | None = None
    stdout_tail: str = Field(default="", max_length=4096)
    stderr_tail: str = Field(default="", max_length=4096)
    parsed: dict[str, float | int | bool | str | None] | None = None
    pins: dict[str, str] = Field(default_factory=dict)
    error: str | None = Field(default=None, max_length=64)


MachineFrame = Union[
    CampaignEvalAckFrame,
    CampaignEvalResultFrame,
    ManagedWorkspaceResultFrame,
    RegisterFrame,
    ReportActualStateFrame,
    TokenRequestFrame,
    RequestReplacementFrame,
    AgentMemoryUpdateFrame,
    AgentInstructionsUpdateFrame,
    AgentInstructionsResultFrame,
    WorkspaceTransferResultFrame,
    RoomArtifactProducedFrame,
    SelfUpdateResultFrame,
    EngineCheckResultFrame,
    EnginesReportFrame,
    EngineUpdateResultFrame,
    WorkspaceAttachReceiptFrame,
    WorkspaceRevokeReceiptFrame,
]


# ── Frame parsing ─────────────────────────────────────────────────────

_SERVER_FRAME_MAP: dict[str, type[BaseModel]] = {
    "campaign_eval_request": CampaignEvalRequestFrame,
    "workspace_transfer_request": WorkspaceTransferRequestFrame,
    "agent_instructions_ack": AgentInstructionsAckFrame,
    "agent_instructions_request": AgentInstructionsRequestFrame,
    "agent_memory_update_ack": AgentMemoryUpdateAckFrame,
    "agent_room_memory_snapshot": AgentRoomMemorySnapshotFrame,
    "managed_workspace_request": ManagedWorkspaceRequestFrame,
    "sync_desired_state": SyncDesiredStateFrame,
    "sync_batch": SyncBatchFrame,
    "token_grant": TokenGrantFrame,
    "drain": DrainFrame,
    "ping": PingFrame,
    "rotate_token": RotateTokenFrame,
    "agent_memory_shared_file_write": AgentMemorySharedFileWriteFrame,
    "agent_memory_shared_file_delete": AgentMemorySharedFileDeleteFrame,
    "self_update": SelfUpdateFrame,
    "engine_check": EngineCheckFrame,
    "engine_rescan": EngineRescanFrame,
    "engine_update": EngineUpdateFrame,
    "workspace_attach_request": WorkspaceAttachRequestFrame,
    "workspace_revoke": WorkspaceRevokeFrame,
}


def parse_server_frame(data: dict) -> ServerFrame:
    """Parse a raw dict from server into the appropriate frame model.

    Raises ValueError if the frame type is unknown.
    """
    frame_type = data.get("type")
    if frame_type not in _SERVER_FRAME_MAP:
        raise ValueError(f"Unknown server frame type: {frame_type!r}")
    return _SERVER_FRAME_MAP[frame_type].model_validate(data)
