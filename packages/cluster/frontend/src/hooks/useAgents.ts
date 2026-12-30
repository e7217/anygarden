import { usePeerRefresh } from './usePeerRefresh'
import { useState, useEffect, useCallback, useRef } from 'react';
import { dropAgentDrafts, setDraftOwner } from '@/lib/agentDrafts'
import { apiFetch } from '@/lib/api';

// #851 — where an agent runs. ``is_local`` is true for this node's own
// machine; the UI marks the others with the machine's name.
export interface AgentPlacement {
  machine_id: string;
  machine_name: string;
  machine_hostname: string;
  is_local: boolean;
}

export interface Agent {
  id: string;
  /** Create response only: the creator's 1:1 room with the new agent. */
  dm_room_id?: string | null;
  name: string;
  engine: string;
  desired_state: string;
  actual_state: string;
  placed_on_machine_id?: string;
  machine_online?: boolean;
  placement?: AgentPlacement | null;
  restart_policy: string;
  // Phase 0 file manifest. `agents_md` is the per-agent system
  // prompt / role / rules body the materializer writes into
  // ``agent_root/AGENTS.md``. Nullable so the admin can clear it.
  agents_md?: string | null;
  // #908 — where the instructions (AGENTS.md, skills) live. ``disk``: the
  // placed machine keeps them and is online; ``disk_offline``: read-only
  // until it reconnects; ``server``: the server copy is still the source.
  instructions_mode?: 'disk' | 'disk_offline' | 'server';
  instructions_revision?: number;
  instructions_synced_at?: string | null;
  reasoning_effort?: string | null;
  model?: string | null;
  provider?: string | null;
  // Issue #493 — per-agent turn timeout (seconds). ``null`` = global
  // default; the UI shows an empty input with a default placeholder.
  turn_timeout_sec?: number | null;
  // Issue #309 — semantic permission tier. ``null`` means the
  // adapter falls back to the ``standard`` tier (= pre-#309
  // hardcoded behaviour); the UI renders ``null`` as ``Default``
  // and only admins can mutate the field.
  permission_level?: 'restricted' | 'standard' | 'trusted' | null;
  // Lifecycle populates this on crash or refused dispatch
  // (e.g. ``spawn_refused_no_rooms``). The admin-agents table
  // surfaces it as a tooltip on ``pending`` / ``crashed`` state
  // badges so admins can tell at a glance why an agent is stuck.
  last_crash_reason?: string | null;
  // Issue #516 — structured "why can't this agent respond" for the
  // not-running family (engine change, no machine for engine, spawn
  // failure, crash, engine drift, no room). ``null`` when the agent
  // is fine. ``message`` is rendered for the admin audience (may carry
  // stderr); the admin UI shows it as a badge + hover so a silent
  // ``pending`` finally explains itself.
  unavailable_reason?: {
    code: string;
    message: string;
    detail?: Record<string, unknown> | null;
    since?: string | null;
  } | null;
  // Issue #101 — admin-chosen avatar override. Both NULL means
  // the UI falls back to the seed-driven initial from EntityAvatar.
  avatar_kind?: string | null;
  avatar_value?: string | null;
  // Issue #148 Part 2 — mirrors the DB opt-out flag. AgentSettingsMenu
  // renders a checked-style toggle that reads this; mutations go
  // through ``updateAgent``.
  context_window_opt_out?: boolean;
  // #938 — workspace tools and the right to propose hires (admin-set).
  workspace_tools?: boolean;
  can_create_agents?: boolean;
  // Issue #271 — public-facing self-introduction surfaced to peers
  // (LLM roster + mention popover + participant list). Capped at 200
  // chars by the REST layer; null when unset.
  description?: string | null;
}

// #908 — one accepted version of an agent's instructions.
export interface InstructionRevision {
  revision: number;
  // #930 — ``campaign``: written by a campaign retrospective.
  source: 'user' | 'agent' | 'system' | 'campaign';
  by_user_id?: string | null;
  restored_from?: number | null;
  /** Why the version was made, e.g. a campaign retrospective's reason. */
  context?: { campaign_id?: string; attempt_id?: string; rationale?: string } | null;
  agents_md: string;
  skills: Record<string, string>;
  created_at: string;
}

export interface EngineModel {
  id: string;
  label: string;
  reasoning_levels: string[];
  // "builtin" (static engines/catalog.py entry) or "gateway"
  // (registered in the LLM Gateway page). Absent on older servers —
  // treat undefined as "builtin".
  source?: 'builtin';
}

export interface EngineCatalog {
  engine: string;
  default_model: string;
  models: EngineModel[];
  reasoning_levels: string[];
  deprecated?: boolean;
  deprecation_note?: string | null;
  // #687 — exact CLI versions the agent adapter accepts (empty = no gate).
  supported_versions?: string[];
}

export interface AvailableEngine {
  engine: string;
  machine_count: number;
  deprecated?: boolean;
  deprecation_note?: string | null;
}

export interface AgentFile {
  path: string;
  content: string;
  updated_at: string;
}

// Read-only snapshot of a library skill attached to an agent.
// Issue #133 — manifest dialog surfaces these as a separate
// read-only section so admins can see which library skills the
// agent actually carries at spawn time, without confusing them
// with the editable ``AgentFile`` rows.
export interface AttachedSkill {
  id: string;
  name: string;
  source: string;
  pinned_rev: string;
  // Paths of extra bundled files (not including SKILL.md). Shown as
  // a list; bodies are not yet available through the preview API.
  extra_files: string[];
}

export interface SkillPreview {
  id: string;
  name: string;
  skill_md: string;
  extra_files: string[];
}

// #219 — states that mean "the machine is still converging on the
// admin's requested lifecycle change". While any agent is in one of
// these the hook runs a short-cadence poll so the UI badge follows
// the transition without needing a hard refresh.
//
// ``pending`` is included because request_start stamps it while
// sync_desired_state is in flight; the daemon's first ``starting``
// report supersedes it within seconds. If the agent ends up stuck in
// ``pending`` (e.g. no suitable machine) the server writes a
// ``last_crash_reason`` — callers can filter on that to avoid an
// infinite poll; the hook itself stays dumb.
const TRANSITIONAL_STATES: ReadonlySet<string> = new Set([
  'pending',
  'starting',
  'stopping',
]);

const TRANSITIONAL_POLL_MS = 1500;

export function useAgents() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [listStatus, setListStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const mutationRevision = useRef(0);
  const listRequest = useRef(0);
  // Tracks agent ids whose start/stop mutation is still awaiting the
  // server response. Buttons consult this to render the disabled /
  // spinner state that closes the "I clicked — is anything happening?"
  // gap (#219). Distinct from ``TRANSITIONAL_STATES``: pendingIds is a
  // purely client-side "request in flight" flag, while the server
  // state is what drives the post-ack poll loop.
  const [pendingIds, setPendingIds] = useState<Set<string>>(() => new Set());

  const fetchAgents = useCallback(async () => {
    const revision = mutationRevision.current;
    const request = ++listRequest.current;
    const current = () => revision === mutationRevision.current && request === listRequest.current;
    try {
      const resp = await apiFetch('/api/v1/agents');
      if (!resp.ok) {
        if (current()) {
          if (resp.status === 401 || resp.status === 403) { setDraftOwner(null); setAgents([]); }
          setListStatus('error');
        }
        return;
      }
      const rows: Agent[] = await resp.json();
      if (current()) {
        if (!Array.isArray(rows)) { setListStatus('error'); return; }
        setAgents(rows);
        setListStatus('ready');
      }
    } catch (error) {
      if (current()) setListStatus('error');
      throw error;
    }
  }, []);

  const refreshPeers = usePeerRefresh('agents', fetchAgents);

  const createAgent = useCallback(async (data: {
    name: string;
    engine: string;
    machine_id?: string;
    request_id?: string;
    description?: string;
    permission_level?: 'restricted' | 'standard' | 'trusted';
    rooms?: string[];
    agents_md?: string;
    files?: Record<string, string>;
    reasoning_effort?: string;
    model?: string;
    provider?: string;
    // #685 — secret-free direct endpoint stored with the agent.
    endpoint?: { base_url: string; api_protocol: 'responses' | 'chat-completions' };
  }) => {
    const resp = await apiFetch('/api/v1/agents', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    if (resp.ok) {
      const created: Agent = await resp.json();
      mutationRevision.current += 1;
      refreshPeers();
      // The POST has committed. Keep the canonical response available even
      // when a follow-up list request fails, so retry cannot duplicate it.
      setAgents(previous => [...previous.filter(agent => agent.id !== created.id), created]);
      void fetchAgents().catch(() => {});
      return created;
    }
    const body = await resp.json().catch(() => ({}));
    throw new Error(body.detail || 'Failed to create agent');
  }, [fetchAgents, refreshPeers]);

  const deleteAgent = useCallback(async (id: string) => {
    const resp = await apiFetch(`/api/v1/agents/${id}`, { method: 'DELETE' });
    if (!resp.ok) throw new Error('Failed to delete agent');
    mutationRevision.current += 1;
    refreshPeers();
    dropAgentDrafts(id);
    // Remove from local state immediately
    setAgents(prev => prev.filter(a => a.id !== id));
  }, [refreshPeers]);

  const markPending = useCallback((id: string, on: boolean) => {
    setPendingIds(prev => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const startAgent = useCallback(async (id: string) => {
    markPending(id, true);
    try {
      const resp = await apiFetch(`/api/v1/agents/${id}/start`, { method: 'POST' });
      if (resp.ok) { refreshPeers(); await fetchAgents(); return await resp.json(); }
      throw new Error('Failed to start agent');
    } finally {
      markPending(id, false);
    }
  }, [fetchAgents, markPending, refreshPeers]);

  const stopAgent = useCallback(async (id: string) => {
    markPending(id, true);
    try {
      const resp = await apiFetch(`/api/v1/agents/${id}/stop`, { method: 'POST' });
      if (resp.ok) { await fetchAgents(); }
    } finally {
      markPending(id, false);
    }
  }, [fetchAgents, markPending]);

  const addAgentToRoom = useCallback(async (agentId: string, roomId: string) => {
    const resp = await apiFetch(`/api/v1/agents/${agentId}/rooms`, {
      method: 'POST',
      body: JSON.stringify({ room_id: roomId }),
    });
    if (!resp.ok) {
      const body = await resp.json().catch(() => ({}));
      throw new Error(body.detail || 'Failed to add agent to room');
    }
    await fetchAgents();
  }, [fetchAgents]);

  const removeAgentFromRoom = useCallback(async (agentId: string, roomId: string) => {
    const resp = await apiFetch(`/api/v1/agents/${agentId}/rooms/${roomId}`, {
      method: 'DELETE',
    });
    if (!resp.ok) {
      const body = await resp.json().catch(() => ({}));
      throw new Error(body.detail || 'Failed to remove agent from room');
    }
    await fetchAgents();
  }, [fetchAgents]);

  // ── Agent manifest editing ───────────────────────────────────────
  //
  // Thin wrappers around the Phase-0 REST surface:
  //   PUT    /api/v1/agents/{id}        — name + agents_md
  //   GET    /api/v1/agents/{id}/files  — list AgentFile rows
  //   PUT    /api/v1/agents/{id}/files  — upsert {path, content}
  //   DELETE /api/v1/agents/{id}/files  — delete by path (body)
  //
  // These are return-value based (instead of updating local state)
  // because the edit dialog owns its own working copy of the file
  // tree and flushes changes in bulk on Save.

  const updateAgent = useCallback(async (
    id: string,
    patch: {
      name?: string;
      agents_md?: string | null;
      agents_md_set?: boolean;
      // Issue #101 — admin-chosen avatar override. Follows the same
      // ``*_set`` idiom as ``agents_md`` to distinguish "omit the
      // field" from "clear to null".
      avatar_kind?: string | null;
      avatar_kind_set?: boolean;
      avatar_value?: string | null;
      avatar_value_set?: boolean;
      // Issue #148 Part 2 — mirrors the server's ``_set`` idiom so a
      // rename PATCH can't accidentally reset the opt-out.
      context_window_opt_out?: boolean;
      context_window_opt_out_set?: boolean;
      workspace_tools?: boolean;
      workspace_tools_set?: boolean;
      can_create_agents?: boolean;
      can_create_agents_set?: boolean;
      // Issue #217 — post-creation editing of model / reasoning_effort
      // on the Overview panel. Backend PUT already supports these via
      // the same ``_set`` idiom.
      model?: string | null;
      provider?: string | null;
      provider_set?: boolean;
      model_set?: boolean;
      reasoning_effort?: string | null;
      reasoning_effort_set?: boolean;
      // Issue #493 — per-agent turn timeout (seconds), same ``_set`` idiom
      // (turn_timeout_sec=null + turn_timeout_sec_set=true clears it).
      turn_timeout_sec?: number | null;
      turn_timeout_sec_set?: boolean;
      permission_level?: 'restricted' | 'standard' | 'trusted' | null;
      permission_level_set?: boolean;
      // Issue #271 — public-facing introduction. ``_set`` idiom lets
      // an admin clear the field (description=null + description_set=true).
      description?: string | null;
      description_set?: boolean;
    },
  ) => {
    const resp = await apiFetch(`/api/v1/agents/${id}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
    if (!resp.ok) {
      const body = await resp.json().catch(() => ({}));
      throw new Error(body.detail || 'Failed to update agent');
    }
    const updated = await resp.json() as Agent;
    mutationRevision.current += 1;
    refreshPeers();
    setAgents(previous => previous.map(agent => agent.id === id ? updated : agent));
    // A successful mutation must not appear rolled back when reconciliation
    // fails. In particular the displayed permission must match the PUT.
    void fetchAgents().catch(() => {});
    return updated;
  }, [fetchAgents, refreshPeers]);

  // #769 — switch the engine in place. Separate endpoint from ``updateAgent``
  // because the server resets engine-specific settings and restarts the agent.
  // #908 — instruction history and restore.
  const fetchInstructionRevisions = useCallback(async (id: string): Promise<InstructionRevision[]> => {
    const resp = await apiFetch(`/api/v1/agents/${id}/instructions/revisions`);
    if (!resp.ok) throw new Error('Failed to load instruction history');
    return await resp.json() as InstructionRevision[];
  }, []);

  const restoreInstructionRevision = useCallback(async (id: string, revision: number) => {
    const resp = await apiFetch(`/api/v1/agents/${id}/instructions/revisions/${revision}/restore`, { method: 'POST' });
    if (!resp.ok) {
      const body = await resp.json().catch(() => ({}));
      throw new Error(typeof body.detail === 'string' ? body.detail : 'Failed to restore instructions');
    }
    const updated = await resp.json() as Agent;
    mutationRevision.current += 1;
    refreshPeers();
    setAgents(previous => previous.map(agent => agent.id === id ? updated : agent));
    return updated;
  }, [refreshPeers]);

  // #907 — move the agent to another machine. The server never does this on
  // its own; it stops the agent on the old machine and starts it on the new.
  const changeAgentMachine = useCallback(async (
    id: string, machineId: string, options: { moveFiles: boolean } = { moveFiles: false },
  ) => {
    // #915 — ``moveFiles`` copies the work files; the request lasts until
    // they have reached the new machine.
    const resp = await apiFetch(`/api/v1/agents/${id}/machine`, {
      method: 'PUT',
      body: JSON.stringify({ machine_id: machineId, move_files: options.moveFiles }),
    });
    if (!resp.ok) {
      const body = await resp.json().catch(() => ({}));
      throw new Error(typeof body.detail === 'string' ? body.detail : 'Failed to change machine');
    }
    const updated = await resp.json() as Agent;
    mutationRevision.current += 1;
    refreshPeers();
    setAgents(previous => previous.map(agent => agent.id === id ? updated : agent));
    void fetchAgents().catch(() => {});
    return updated;
  }, [fetchAgents, refreshPeers]);

  const changeAgentEngine = useCallback(async (
    id: string,
    change: { engine: string; provider: string | null; model: string | null },
  ) => {
    const resp = await apiFetch(`/api/v1/agents/${id}/engine`, {
      method: 'PUT',
      body: JSON.stringify(change),
    });
    if (!resp.ok) {
      const body = await resp.json().catch(() => ({}));
      throw new Error(typeof body.detail === 'string' ? body.detail : 'Failed to change engine');
    }
    const updated = await resp.json() as Agent;
    mutationRevision.current += 1;
    refreshPeers();
    setAgents(previous => previous.map(agent => agent.id === id ? updated : agent));
    void fetchAgents().catch(() => {});
    return updated;
  }, [fetchAgents, refreshPeers]);

  const fetchAgentFiles = useCallback(async (id: string): Promise<AgentFile[]> => {
    const resp = await apiFetch(`/api/v1/agents/${id}/files`);
    if (!resp.ok) {
      const body = await resp.json().catch(() => ({}));
      throw new Error(body.detail || 'Failed to list agent files');
    }
    return await resp.json();
  }, []);

  const upsertAgentFile = useCallback(async (
    id: string,
    path: string,
    content: string,
  ): Promise<AgentFile> => {
    const resp = await apiFetch(`/api/v1/agents/${id}/files`, {
      method: 'PUT',
      body: JSON.stringify({ path, content }),
    });
    if (!resp.ok) {
      const body = await resp.json().catch(() => ({}));
      throw new Error(body.detail || 'Failed to save file');
    }
    return await resp.json();
  }, []);

  const deleteAgentFile = useCallback(async (id: string, path: string) => {
    const resp = await apiFetch(`/api/v1/agents/${id}/files`, {
      method: 'DELETE',
      body: JSON.stringify({ path }),
    });
    if (!resp.ok) {
      const body = await resp.json().catch(() => ({}));
      throw new Error(body.detail || 'Failed to delete file');
    }
  }, []);

  // Issue #133 — attached library skills for the manifest dialog.
  // Reuses the admin skills endpoint with a client-side filter on
  // ``attached_agent_ids``; keeps the server API unchanged.
  const fetchAttachedSkills = useCallback(async (
    agentId: string,
  ): Promise<AttachedSkill[]> => {
    const resp = await apiFetch('/api/v1/admin/skills');
    if (!resp.ok) return [];
    const rows: Array<{
      id: string;
      name: string;
      source: string;
      pinned_rev: string;
      scripts_detected: string[];
      attached_agent_ids: string[];
      status: string;
    }> = await resp.json();
    return rows
      .filter(r => r.status === 'approved' && r.attached_agent_ids.includes(agentId))
      .map(r => ({
        id: r.id,
        name: r.name,
        source: r.source,
        pinned_rev: r.pinned_rev,
        extra_files: r.scripts_detected,
      }));
  }, []);

  // Fetch SKILL.md body for readonly viewing. Lazy — only called
  // when the admin actually selects a skill file node.
  const fetchSkillPreview = useCallback(async (
    skillId: string,
  ): Promise<SkillPreview | null> => {
    const resp = await apiFetch(`/api/v1/admin/skills/${skillId}/preview`);
    if (!resp.ok) return null;
    return await resp.json();
  }, []);

  const [availableEngines, setAvailableEngines] = useState<AvailableEngine[]>([]);

  const fetchAvailableEngines = useCallback(async () => {
    const resp = await apiFetch('/api/v1/agents/engines/available');
    if (resp.ok) setAvailableEngines(await resp.json());
  }, []);

  // Fetch model catalog for a specific engine. Returns null when the
  // engine is not in the static catalog (e.g. a custom "echo" engine
  // running on a dev machine), letting the caller skip the model
  // dropdown entirely instead of displaying an empty one.
  const fetchEngineCatalog = useCallback(async (engineName: string): Promise<EngineCatalog | null> => {
    const resp = await apiFetch(`/api/v1/agents/engines/${encodeURIComponent(engineName)}/models`);
    if (!resp.ok) return null;
    const catalog = await resp.json();
    return Array.isArray(catalog?.models) ? catalog : null;
  }, []);

  useEffect(() => { void fetchAgents().catch(() => {}); void fetchAvailableEngines().catch(() => {}); }, [fetchAgents, fetchAvailableEngines]);

  // #219 — while any agent is visibly transitioning, refetch on a
  // short cadence so the badge catches up within a second or two of
  // the machine's next report. Stops automatically as soon as every
  // agent has settled (running / stopped / crashed / idle). We skip
  // agents with ``last_crash_reason`` set while still in ``pending``
  // because those indicate a sticky failure (e.g. no suitable machine)
  // and would otherwise hold the poll open forever.
  useEffect(() => {
    const hasTransitional = agents.some(a => {
      if (!TRANSITIONAL_STATES.has(a.actual_state)) return false;
      if (a.actual_state === 'pending' && a.last_crash_reason) return false;
      return true;
    });
    if (!hasTransitional) return;
    // A hidden tab skips its polls and catches up when shown again.
    const tick = () => {
      if (document.visibilityState !== 'hidden') void fetchAgents().catch(() => {});
    };
    const timer = window.setInterval(tick, TRANSITIONAL_POLL_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [agents, fetchAgents]);

  return {
    agents,
    listStatus,
    pendingIds,
    availableEngines,
    fetchAvailableEngines,
    fetchEngineCatalog,
    createAgent,
    deleteAgent,
    startAgent,
    stopAgent,
    addAgentToRoom,
    removeAgentFromRoom,
    fetchAgents,
    updateAgent,
    changeAgentEngine,
    changeAgentMachine,
    fetchInstructionRevisions,
    restoreInstructionRevision,
    fetchAgentFiles,
    upsertAgentFile,
    deleteAgentFile,
    fetchAttachedSkills,
    fetchSkillPreview,
  };
}
