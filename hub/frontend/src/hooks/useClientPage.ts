import { useState } from "react";

/**
 * One page of a list that is already fully loaded, for lists whose API
 * returns everything at once.
 *
 * The page goes back to the first whenever `resetKey` changes (a new search
 * or filter), and stays within range when items are removed.
 */
export function useClientPage<T>(
  items: readonly T[],
  pageSize: number,
  resetKey: string,
) {
  const [state, setState] = useState({ key: resetKey, page: 0 });
  const lastPage = Math.max(0, Math.ceil(items.length / pageSize) - 1);
  const page = state.key === resetKey ? Math.min(state.page, lastPage) : 0;
  return {
    page,
    setPage: (next: number) => setState({ key: resetKey, page: next }),
    pageItems: items.slice(page * pageSize, (page + 1) * pageSize),
  };
}
