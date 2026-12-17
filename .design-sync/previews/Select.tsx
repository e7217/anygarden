import { Select, Label } from 'anygarden-frontend';

export const Machine = () => (
  <div style={{ display: 'grid', gap: 'var(--space-2)' }}>
    <Label htmlFor="machine">Machine</Label>
    <Select id="machine" defaultValue="studio-01">
      <option>studio-01</option>
      <option>studio-02</option>
    </Select>
  </div>
);
