import { useState } from 'react';
import { AgentApproval } from 'anygarden-frontend';

export function Example() {
  const [answer, decide] = useState<boolean | null>(null);
  return <AgentApproval question="Share the review?" impact="All members of Product can read login-review.md."
    status={answer === null ? 'Pending' : answer ? 'Approved · Delivery unconfirmed' : 'Declined'}
    decision={answer === null ? { approve: 'Approve', decline: 'Decline', onDecide: decide } : undefined} />;
}
