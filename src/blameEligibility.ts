import { Status } from "./common/types";

export function canBlameStatus(status: string | null | undefined): boolean {
  if (status === null || status === undefined) {
    return false;
  }

  return (
    status !== Status.ADDED &&
    status !== Status.UNVERSIONED &&
    status !== Status.IGNORED &&
    status !== Status.REPLACED
  );
}
