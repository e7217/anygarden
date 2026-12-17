// Multiline form input.
import { Textarea } from 'anygarden-frontend';

export const Empty = () => (
  <div style={{ maxWidth: 440 }}><Textarea aria-label="Instructions" placeholder="Agent instructions…" /></div>
);

export const WithText = () => (
  <div style={{ maxWidth: 440 }}>
    <Textarea aria-label="Instructions" defaultValue="Summarize the test results before handing off for review." />
  </div>
);
