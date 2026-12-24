import type { Machine } from '@/hooks/useMachines'

/** The machine this server itself runs on (an integrated node). */
export function isServerMachine(machine: Pick<Machine, 'labels'> | undefined): boolean {
  return !!machine?.labels?.['anygarden.local_node_id']
}

/**
 * Whether agents on ``machine`` run on the computer the person is sitting at:
 * the server's own machine, reached over loopback. From another device the
 * machine keeps its name.
 */
export function isThisComputer(machine: Pick<Machine, 'labels'> | undefined, hostname = window.location.hostname): boolean {
  return isServerMachine(machine) && (['localhost', '127.0.0.1', '[::1]', '::1'].includes(hostname))
}
