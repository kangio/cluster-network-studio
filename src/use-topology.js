import { useEffect, useState } from "react";
import { planningApi } from "./planning.js";

// A response is only valid for the exact input currently displayed.
export function useTopology(config, workload, changes) {
  const modelKey = JSON.stringify(config);
  const key = config ? JSON.stringify({ config, workload, changes }) : "";
  const delay = workload ? 100 : 0;
  const [state, setState] = useState({});
  const current = state.key === key;
  useEffect(() => {
    if (!key || current) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      planningApi("topology", JSON.parse(key), { signal: controller.signal })
        .then(data => {
          if (!controller.signal.aborted) setState({ key, modelKey, data });
        })
        .catch(e => {
          if (!controller.signal.aborted) setState({ key, error: e.message });
        });
    }, delay);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, current, delay, modelKey]);
  return {
    data: current ? state.data : null,
    // Pool labels are stable during allocation edits. Never reuse placements.
    deployments: modelKey === state.modelKey ? state.data?.deployments : null,
    error: current ? state.error : null,
    loading: !!key && !current,
    accept: data => setState({ key: JSON.stringify({ config: data.config }), data }),
  };
}
