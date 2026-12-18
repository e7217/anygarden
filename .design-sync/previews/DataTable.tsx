import { DataTable, TableHeader, TableHead, TableBody, TableRow, TableCell } from 'anygarden-frontend'

export const TaskList = () => (
  <div className="workspace-ui">
    <DataTable label="Inbox">
      <TableHeader><TableRow><TableHead>Title</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
      <TableBody>
        <TableRow data-state="selected"><TableCell>Review report</TableCell><TableCell>Needs approval</TableCell></TableRow>
        <TableRow><TableCell>Mobile checks</TableCell><TableCell>In progress</TableCell></TableRow>
      </TableBody>
    </DataTable>
  </div>
)
