import { AgentNodeCard } from 'anygarden-frontend';

export const States = () => (
  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-4)', padding: 'var(--space-2)' }}>
    <AgentNodeCard label="Developer" detail="Responding" selected />
    <AgentNodeCard label="Quality assurance" detail="Waiting for review" />
    <AgentNodeCard label="Documentation" detail="Offline" disabled />
  </div>
);
