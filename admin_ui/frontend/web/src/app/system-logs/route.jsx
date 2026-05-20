import { useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { AppShell } from "@/components/layout/AppShell";
import { Card, PillButton } from "@/components/ui/core";
import { Banner, LoadingBlock, PageHeader } from "@/components/ui/shell";
import { api } from "@/lib/api";

const DEFAULT_CONTAINERS = ["ai_engine", "admin_ui", "local_ai_server", "updater-runner"];

export default function LogsPage() {
  const [selected, setSelected] = useState("ai_engine");
  const [tail, setTail] = useState(300);
  const [search, setSearch] = useState("");

  const [containersQuery, healthQuery] = useQueries({
    queries: [
      {
        queryKey: ["logs-containers"],
        queryFn: async () => (await api.get("/api/system/containers")).data,
      },
      {
        queryKey: ["logs-health"],
        queryFn: async () => (await api.get("/api/system/health")).data,
        retry: false,
      },
    ],
  });

  const containerNames = useMemo(() => {
    const names = (containersQuery.data || []).map((container) => container.name).filter(Boolean);
    return Array.from(new Set([...DEFAULT_CONTAINERS, ...names]));
  }, [containersQuery.data]);

  const logsQuery = useQuery({
    queryKey: ["container-logs", selected, tail, search],
    queryFn: async () => {
      const params = new URLSearchParams({ tail: String(tail) });
      if (search.trim()) {
        params.set("q", search.trim());
      }
      return (await api.get(`/api/logs/${encodeURIComponent(selected)}?${params.toString()}`)).data;
    },
    retry: false,
  });

  async function refreshAll() {
    await Promise.all([
      containersQuery.refetch(),
      healthQuery.refetch(),
      logsQuery.refetch(),
    ]);
  }

  if (containersQuery.isLoading || healthQuery.isLoading) {
    return (
      <AppShell>
        <LoadingBlock label="Loading Logs" />
      </AppShell>
    );
  }

  return (
    <AppShell>
      <div className="space-y-8">
        <PageHeader
          eyebrow="Runtime Logs"
          title="Logs"
          description="Read Docker logs through the backend log API for the Admin UI, AI Engine, and other AVA services."
          actions={
            <PillButton onClick={refreshAll}>
              <span className="flex items-center gap-2">
                <RefreshCw size={14} className={containersQuery.isFetching || healthQuery.isFetching || logsQuery.isFetching ? "animate-spin" : ""} />
                Refresh
              </span>
            </PillButton>
          }
        />

        {logsQuery.error ? (
          <Banner tone="warning">
            {logsQuery.error?.response?.data?.detail || "Selected container logs could not be loaded."}
          </Banner>
        ) : null}

        <section className="grid gap-6 xl:grid-cols-12">
          <Card className="xl:col-span-3 rounded-[32px] p-8">
            <p className="text-[10px] font-bold uppercase tracking-[0.35em] text-[#838282]">
              Containers
            </p>
            <div className="mt-6 space-y-2">
              {containerNames.map((name) => (
                <button
                  key={name}
                  type="button"
                  onClick={() => setSelected(name)}
                  className={`w-full rounded-full px-4 py-3 text-left text-[11px] font-bold uppercase tracking-[0.15em] transition-all ${selected === name ? "bg-[#111111] text-white" : "bg-white text-[#666666] hover:bg-[#111111]/5"}`}
                >
                  {name}
                </button>
              ))}
            </div>

            <div className="mt-8 space-y-4">
              <label className="block">
                <span className="text-[10px] font-bold uppercase tracking-[0.25em] text-[#838282]">
                  Tail
                </span>
                <input
                  type="number"
                  min="20"
                  max="5000"
                  value={tail}
                  onChange={(event) => setTail(Number(event.target.value) || 300)}
                  className="mt-2 w-full border border-[#111111]/10 bg-white px-4 py-3 text-sm outline-none focus:border-[#111111]"
                />
              </label>
              <label className="block">
                <span className="text-[10px] font-bold uppercase tracking-[0.25em] text-[#838282]">
                  Search
                </span>
                <input
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  className="mt-2 w-full border border-[#111111]/10 bg-white px-4 py-3 text-sm outline-none focus:border-[#111111]"
                  placeholder="Optional filter"
                />
              </label>
            </div>
          </Card>

          <div className="space-y-6 xl:col-span-9">
            <div className="grid gap-4 md:grid-cols-3">
              <Stat label="Selected" value={selected} />
              <Stat label="Backend Health" value={healthQuery.data ? "Reachable" : "Unknown"} />
              <Stat label="Returned From" value={logsQuery.data?.name || selected} />
            </div>

            <Card className="rounded-[32px] p-8">
              <p className="text-[10px] font-bold uppercase tracking-[0.35em] text-[#838282]">
                Raw Output
              </p>
              <pre className="mt-6 min-h-[65vh] overflow-auto whitespace-pre-wrap rounded-[24px] bg-[#111111] p-5 font-mono text-xs leading-5 text-white">
                {logsQuery.isLoading ? "Loading logs..." : logsQuery.data?.logs || "No logs returned."}
              </pre>
            </Card>
          </div>
        </section>
      </div>
    </AppShell>
  );
}

function Stat({ label, value }) {
  return (
    <Card className="rounded-[28px] p-6">
      <p className="text-[10px] font-bold uppercase tracking-[0.28em] text-[#838282]">
        {label}
      </p>
      <p className="mt-3 break-all text-lg font-bold">{value || "-"}</p>
    </Card>
  );
}
