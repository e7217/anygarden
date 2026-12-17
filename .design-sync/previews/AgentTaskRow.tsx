import { AgentTaskRow } from 'anygarden-frontend';

export const Example = () => (
  <div>
    <AgentTaskRow label="Frontend" description="Login validation" status="Waiting for reply" />
    <AgentTaskRow label="Code review" status="Completed" />
  </div>
);
