import { MAX_GROUP_MEMBERS } from "@peerchat/contracts";

export function normalizedDirectKey(firstId: string, secondId: string) {
  return [firstId, secondId].sort().join(":");
}

export function fallbackRecipients(members: string[], sender: string, receivedBy: string[]) {
  return members.filter((id) => id !== sender && !receivedBy.includes(id));
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

export function checkCapacity(count: number) {
  if (count >= MAX_GROUP_MEMBERS)
    throw new ApiError(409, `This group is full. Groups support up to ${MAX_GROUP_MEMBERS} members.`);
}
