import { DetailPanel } from 'anygarden-frontend'

export const SelectedItem = () => (
  <DetailPanel label="Task" closeLabel="Close details" onClose={() => {}} className="workspace-ui w-80">
    <h2 className="text-lead">Review report</h2>
    <p className="text-caption">Waiting for approval</p>
  </DetailPanel>
)
