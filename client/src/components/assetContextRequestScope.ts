type Operation = "read" | "link";
type Ticket = { readonly generation: number; readonly operation: Operation };

/**
 * Component-local ownership of asynchronous Inventory operations. A query
 * edit can supersede an outstanding read, but may not supersede a write:
 * the latter may already have been committed remotely.
 */
export function createAssetContextRequestScope() {
  let generation = 0;
  let active: Ticket | null = null;
  return {
    begin(operation: Operation): Ticket | null {
      if (active !== null) return null;
      active = { generation: ++generation, operation };
      return active;
    },
    isCurrent(ticket: Ticket): boolean {
      return active === ticket;
    },
    finish(ticket: Ticket): boolean {
      if (active !== ticket) return false;
      active = null;
      return true;
    },
    invalidateRead(): boolean {
      if (active?.operation === "link") return false;
      active = null;
      return true;
    },
    reset(): void {
      active = null;
    },
  };
}
