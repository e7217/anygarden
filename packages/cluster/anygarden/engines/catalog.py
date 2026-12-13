"""Static model and reasoning choices for Codex and Pi.

Pi choices are scoped to an explicit provider; direct endpoint configuration
validates its selection separately. This catalog does not call providers.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Optional


@dataclass(frozen=True)
class EngineModel:
    """A single model offered by an engine."""

    id: str
    """Identifier passed to the adapter (e.g. ``"gpt-6.2-sol"``)."""

    label: str
    """Human-friendly display name."""

    reasoning_levels: tuple[str, ...] = ()
    """Reasoning levels this specific model supports. Falls back to the
    engine-level ``reasoning_levels`` when empty."""


@dataclass(frozen=True)
class EngineCatalogEntry:
    """Catalog entry for one engine (codex, claude-code, etc.)."""

    engine: str
    default_model: str
    models: tuple[EngineModel, ...]
    reasoning_levels: tuple[str, ...]
    """Engine-level default reasoning levels. Individual models may
    narrow this via their own ``reasoning_levels``."""

    deprecated: bool = False
    """Issue #355 Phase 6 — flag the engine as legacy.

    ``True`` means the admin UI should sort the engine after
    non-deprecated alternatives, badge it as 'legacy', and the API
    should expose the flag so frontends can render guidance toward
    the recommended replacement (typically ``openhands``). The flag
    does **not** disable the engine — agents already pinned to it
    keep running. Actual removal lives in a separate issue tracked
    after Phase 5 validation in ``docs/decisions/005-openhands-
    validation-plan.md`` clears the four decision criteria.

    All existing CLI engines default to ``False`` until those
    criteria pass — flipping prematurely would force a UX
    transition before the empirical case for migration is on
    record.
    """

    supported_versions: tuple[str, ...] = ()
    """#687 — exact CLI versions the agent adapter's version gate accepts.

    Mirrors ``SUPPORTED_VERSIONS`` in ``anygarden.agent.runtime.execution``
    (kept in sync by test; the server does not depend on the agent
    package). The admin UI compares a machine's detected engine version
    against this list to warn before an agent fails with
    ``UNSUPPORTED_RUNTIME``. Empty means "no version gate"."""

    deprecation_note: Optional[str] = None
    """Human-readable rationale shown alongside the legacy badge.

    Pre-#355 entries leave this ``None``. When ``deprecated=True``
    is set later, a one-line note here explains the recommended
    replacement and links to the validation results so the admin
    UI can render context, not just a flag."""


ENGINE_CATALOG: dict[str, EngineCatalogEntry] = {
    # Suggestions only: model IDs depend on the explicitly selected provider.
    # Do not apply a cross-provider default; custom model IDs remain accepted.
    "pi-cli": EngineCatalogEntry(
        engine="pi-cli",
        default_model="",
        models=(EngineModel(id="glm-5.3-flash", label="GLM 5.3 Flash (zai)"),),
        reasoning_levels=(),
        supported_versions=("0.85.1",),
    ),
    # Codex CLI (exec) engine. Reasoning levels come from the backend's
    # own validation error (none/minimal/low/medium/high/xhigh/max — see
    # module docstring). Model list verified by round-tripping an actual
    # ``codex exec`` call with a ChatGPT-account login; Codex does no
    # client-side model-id validation, so the source of truth is what the
    # backend accepts. Other binary IDs (gpt-5.4-pro, gpt-5.2-codex,
    # gpt-5.1-codex-max/mini) return "not supported with a ChatGPT account"
    # and are omitted. (#506 removed the SDK ``codex`` entry.)
    #
    # GPT-6 (astra 2026-09-04; sol and luna 2026-09-22) keeps the codename
    # tiers: astra (frontier), sol (workhorse), luna (fast/cheap). Each
    # model's reasoning levels are the ones codex itself lists for it:
    # astra/sol add ``ultra``, and GPT-6 rejects ``minimal``. All three were
    # live-verified against codex 0.155.1 on 2026-09-23 (#692).
    # ``default_model`` is ``sol``, the tier codex calls its workhorse, for
    # the same cost/quality reason terra was the GPT-5.6 default. Operators
    # can pick astra per agent when a task needs the frontier model.
    #
    # GPT-6.1 sol (2026-09-30) is codex's "latest workhorse" and demotes
    # gpt-6-sol to "previous generation"; it has the same reasoning levels.
    # Live-verified (low and ultra) against codex 0.159.0 on 2026-09-30 and
    # made the default. gpt-6-sol stays for agents already pinned to it.
    #
    # GPT-6.1 terra appeared in codex 0.164.0's list (2026-11-09) with the
    # same reasoning levels as sol. Live-verified (low and ultra; minimal
    # rejected) against codex 0.164.0 on 2026-11-09 (#996). The backend also
    # accepts ``none`` for it, but codex does not list that level, so the
    # catalog keeps codex's list. Codex describes terra only generically, so
    # gpt-6.1-sol stays the default.
    #
    # GPT-6.2 sol and astra (2026-11-17) top codex 0.170.0's list: sol is its
    # "go-to model for coding and everyday work", astra its "most capable",
    # and gpt-6.1-sol and gpt-6-astra become "previous generation". Both keep
    # the GPT-6.1 reasoning levels. Live-verified (low and ultra; minimal
    # rejected) against codex 0.170.0 on 2026-11-19 (#1055), and gpt-6.2-sol
    # is now the default. Codex 0.164.0 gets "not supported when using Codex
    # with a ChatGPT account" for the 6.2 ids, so machines need a newer codex.
    # The models follow codex's own list order.
    #
    # GPT-6.3 astra (2026-12-12) tops codex 0.177.4's list as its "most
    # capable and intuitive model". Live-verified (low, ultra and persistent
    # accepted; minimal rejected) against codex 0.177.4 on 2026-12-13 (#1085); codex
    # 0.170.0 gets "not supported when using Codex with a ChatGPT account".
    # Codex also lists ``persistent`` for it, a mode that keeps working for
    # up to 24 hours; the catalog leaves it out until that is reconciled
    # with the turn timeout and report flow. gpt-6.2-sol stays the default
    # (astra is the frontier tier, and older codex installs would fail).
    #
    # The same 2026-09-30 check realigned the older models with codex's own
    # lists: the backend now rejects ``minimal`` for every model (gpt-5.5
    # answers "Supported values are: none, low, medium, high, xhigh"), and
    # gpt-5.6 sol/terra gained ``ultra``. The engine-level list keeps
    # ``minimal`` for custom models served through a provider gateway.
    #
    # #692 removed gpt-5.4, gpt-5.4-mini, gpt-5.3-codex, gpt-5.3-codex-spark
    # and gpt-5.2: the backend now answers them with "not supported when
    # using Codex with a ChatGPT account". GPT-5.6 and 5.5 still work
    # (codex labels them "Older"/"Legacy") and stay available for agents
    # already pinned to them.
    "codex-cli": EngineCatalogEntry(
        engine="codex-cli",
        default_model="gpt-6.2-sol",
        models=(
            EngineModel(
                id="gpt-6.3-astra",
                label="GPT-6.3 Astra",
                reasoning_levels=("low", "medium", "high", "xhigh", "max", "ultra"),
            ),
            EngineModel(
                id="gpt-6.2-sol",
                label="GPT-6.2 Sol",
                reasoning_levels=("low", "medium", "high", "xhigh", "max", "ultra"),
            ),
            EngineModel(
                id="gpt-6.2-astra",
                label="GPT-6.2 Astra",
                reasoning_levels=("low", "medium", "high", "xhigh", "max", "ultra"),
            ),
            EngineModel(
                id="gpt-6.1-terra",
                label="GPT-6.1 Terra",
                reasoning_levels=("low", "medium", "high", "xhigh", "max", "ultra"),
            ),
            EngineModel(
                id="gpt-6.1-sol",
                label="GPT-6.1 Sol",
                reasoning_levels=("low", "medium", "high", "xhigh", "max", "ultra"),
            ),
            EngineModel(
                id="gpt-6-astra",
                label="GPT-6 Astra",
                reasoning_levels=("low", "medium", "high", "xhigh", "max", "ultra"),
            ),
            EngineModel(
                id="gpt-6-sol",
                label="GPT-6 Sol",
                reasoning_levels=("low", "medium", "high", "xhigh", "max", "ultra"),
            ),
            EngineModel(
                id="gpt-6-luna",
                label="GPT-6 Luna",
                reasoning_levels=("low", "medium", "high", "xhigh", "max"),
            ),
            EngineModel(
                id="gpt-5.6-sol",
                label="GPT-5.6 Sol",
                reasoning_levels=("low", "medium", "high", "xhigh", "max", "ultra"),
            ),
            EngineModel(
                id="gpt-5.6-terra",
                label="GPT-5.6 Terra",
                reasoning_levels=("low", "medium", "high", "xhigh", "max", "ultra"),
            ),
            EngineModel(
                id="gpt-5.6-luna",
                label="GPT-5.6 Luna",
                reasoning_levels=("low", "medium", "high", "xhigh", "max"),
            ),
            EngineModel(
                id="gpt-5.5",
                label="GPT-5.5",
                reasoning_levels=("low", "medium", "high", "xhigh"),
            ),
        ),
        reasoning_levels=(
            "minimal",
            "low",
            "medium",
            "high",
            "xhigh",
            "max",
            "ultra",
        ),
        # Codex CLI versions are observed for session fencing, then tried.
        # The subprocess protocol determines compatibility at execution time.
        supported_versions=(),
    ),
    # Claude Code: ``--effort`` (session flag) accepts
    # ``low/medium/high/xhigh/max``. There is no ``disabled`` option at
    # the CLI — the API-level ``extended_thinking`` / ``adaptive``
    # abstractions are hidden behind the single effort knob. Model IDs
    # come from the shipped binary's symbol table (v2.1.116).

}


def get_engine_entry(engine: str) -> Optional[EngineCatalogEntry]:
    """Return the catalog entry for ``engine`` or ``None`` if unknown."""
    return ENGINE_CATALOG.get(engine)


def is_valid_model(engine: str, model: str) -> bool:
    """Is ``model`` listed under ``engine`` in the catalog?"""
    entry = get_engine_entry(engine)
    if entry is None:
        return False
    return any(m.id == model for m in entry.models)


def is_valid_reasoning_effort(engine: str, effort: str, model: Optional[str] = None) -> bool:
    """Is ``effort`` a supported reasoning level for this engine/model?

    If ``model`` is provided and it has a non-empty ``reasoning_levels``,
    the per-model list takes precedence. Otherwise the engine-level
    ``reasoning_levels`` is used.
    """
    entry = get_engine_entry(engine)
    if entry is None:
        return False
    if model is not None:
        model_entry = next((m for m in entry.models if m.id == model), None)
        if model_entry is not None and model_entry.reasoning_levels:
            return effort in model_entry.reasoning_levels
    return effort in entry.reasoning_levels


def is_deprecated(engine: str) -> bool:
    """Is ``engine`` flagged as legacy in the catalog (#355 Phase 6)?

    Returns ``False`` when the engine is unknown — preserves the
    pre-#355 behaviour for callers that previously checked
    ``get_engine_entry(...) is not None`` to gate "engine exists"
    decisions. Use this helper when the surface needs a yes/no
    answer (e.g. UI sort key, API response field). For richer
    detail (the ``deprecation_note``), read the entry directly via
    ``get_engine_entry``.
    """
    entry = get_engine_entry(engine)
    return entry is not None and entry.deprecated
