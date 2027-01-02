import { createFileRoute } from "@tanstack/react-router";
import { useContext } from "react";
import { AdminDataContext } from "@/components/admin-context";
import { ChevronLeft, ChevronRight, Loader, Search } from "lucide-react";
import { Avatar } from "@/components/Avatar";
import { fmtDate } from "@/components/admin-ui";
import { cn } from "@/utils/cn";
import { getPlanName, type PlanTier } from "@/utils/subscription";
import type { AdminOverview, AdminUserRow } from "@/utils/admin";
export const Route = createFileRoute("/admin/users")({
  head: () => ({ meta: [{ title: "Users — Admin" }] }),
  component: UsersPage,
});

function UsersPage() {
  const ctx = useContext(AdminDataContext);
  const overview = (ctx as { overview: AdminOverview }).overview;
  const users = ctx.users as AdminUserRow[];
  const {
    usersTotal,
    usersLoading,
    searchInput,
    setSearchInput,
    appliedQuery,
    setAppliedQuery,
    sort,
    setSort,
    planFilter,
    setPlanFilter,
    kindFilter,
    setKindFilter,
    offset,
    setOffset,
    loadUsers,
    setSelectedId,
    toggleBanRow,
    togglePersonalBlock,
    PAGE_SIZE,
  } = ctx;
  return (
    <section aria-label="Users" className="mt-4 rounded-[2rem] border border-border bg-card p-5">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm font-semibold">Users</p>
        <span className="text-xs text-muted-foreground">{usersTotal} total</span>
        <form
          className="ml-auto flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setOffset(0);
            setAppliedQuery(searchInput);
            void loadUsers(searchInput, 0, sort, planFilter, kindFilter);
          }}
        >
          <div className="flex items-center gap-2 rounded-full border border-border bg-background px-3">
            <Search className="h-3.5 w-3.5 text-muted-foreground" />
            <input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={overview.isAdmin ? "Search name or email…" : "Search by name…"}
              className="h-9 w-40 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
            />
          </div>
          <select
            value={sort}
            onChange={(e) => {
              setSort(e.target.value);
              setOffset(0);
            }}
            aria-label="Sort users"
            className="h-9 rounded-full border border-border bg-background px-2.5 text-xs outline-none"
          >
            <option value="joined">Newest joined</option>
            <option value="name">Name A–Z</option>
            <option value="posts">Most posts</option>
            <option value="lastActive">Recently active</option>
          </select>
          <select
            value={planFilter}
            onChange={(e) => {
              setPlanFilter(e.target.value);
              setOffset(0);
            }}
            aria-label="Filter by plan"
            className="h-9 rounded-full border border-border bg-background px-2.5 text-xs outline-none"
          >
            <option value="all">All plans</option>
            <option value="free">Free</option>
            <option value="pro">Plus</option>
            <option value="premium">Pro</option>
            <option value="unlimited">Max</option>
          </select>
          <select
            value={kindFilter}
            onChange={(e) => {
              setKindFilter(e.target.value);
              setOffset(0);
            }}
            aria-label="Filter by account type"
            className="h-9 rounded-full border border-border bg-background px-2.5 text-xs outline-none"
          >
            <option value="all">All accounts</option>
            <option value="real">Real users</option>
            <option value="team">Team</option>
            <option value="test">Test</option>
          </select>
          <button
            type="submit"
            className="rounded-full bg-foreground px-3.5 py-1.5 text-[11px] font-semibold text-background"
          >
            Search
          </button>
        </form>
      </div>

      {usersLoading ? (
        <p className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
          <Loader className="h-4 w-4 animate-spin text-orange" /> Loading users…
        </p>
      ) : users.length > 0 ? (
        <>
          <div className="mt-3 divide-y divide-border">
            {users.map((user) => (
              <button
                key={user.id}
                type="button"
                onClick={() => {
                  if (overview.isAdmin) setSelectedId(user.id);
                }}
                className={cn(
                  "flex w-full items-center gap-3 py-3 text-left transition-colors",
                  overview.isAdmin && "hover:bg-secondary/60",
                )}
              >
                <Avatar name={user.name} className="h-9 w-9" textClassName="text-[10px]" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">
                    {user.name}
                    {user.accountKind !== "real" ? (
                      <span className="ml-1.5 rounded-full bg-secondary px-2 py-0.5 align-middle text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                        {user.accountKind}
                      </span>
                    ) : null}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {overview.isAdmin ? user.email : "Signed-in user"}
                  </span>
                </span>
                <span className="hidden text-right text-xs text-muted-foreground md:block">
                  <span className="block">Joined {fmtDate(user.createdAt)}</span>
                  <span className="block">
                    {user.postCount} posts · Last active {fmtDate(user.lastActive)}
                  </span>
                </span>
                <span className="shrink-0 rounded-full bg-orange px-2.5 py-0.5 text-[11px] font-semibold text-white">
                  {getPlanName(user.plan as PlanTier)}
                </span>
                {overview.isAdmin ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void toggleBanRow(user);
                    }}
                    className={
                      user.banned
                        ? "shrink-0 rounded-full border border-border px-2.5 py-1 text-[10px] font-semibold text-muted-foreground"
                        : "shrink-0 rounded-full bg-destructive px-2.5 py-1 text-[10px] font-semibold text-white"
                    }
                  >
                    {user.banned ? "Unban" : "Ban"}
                  </button>
                ) : user.sub ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void togglePersonalBlock(user);
                    }}
                    className={
                      user.blockedByMe
                        ? "shrink-0 rounded-full border border-border px-2.5 py-1 text-[10px] font-semibold text-muted-foreground"
                        : "shrink-0 rounded-full border border-orange px-2.5 py-1 text-[10px] font-semibold text-orange"
                    }
                  >
                    {user.blockedByMe ? "Unblock" : "Block"}
                  </button>
                ) : null}
                {overview.isAdmin ? (
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                ) : null}
              </button>
            ))}
          </div>
          <div className="mt-3 flex items-center justify-between text-xs text-muted-foreground">
            <span>
              Showing {users.length === 0 ? 0 : offset + 1}–{offset + users.length} of {usersTotal}
            </span>
            <span className="flex gap-2">
              <button
                type="button"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                className="flex items-center gap-1 rounded-full border border-border px-3 py-1 font-semibold disabled:opacity-40"
              >
                <ChevronLeft className="h-3 w-3" /> Prev
              </button>
              <button
                type="button"
                disabled={offset + PAGE_SIZE >= usersTotal}
                onClick={() => setOffset(offset + PAGE_SIZE)}
                className="flex items-center gap-1 rounded-full border border-border px-3 py-1 font-semibold disabled:opacity-40"
              >
                Next <ChevronRight className="h-3 w-3" />
              </button>
            </span>
          </div>
        </>
      ) : (
        <p className="mt-4 text-sm text-muted-foreground">No users match.</p>
      )}
    </section>
  );
}
