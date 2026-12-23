import { useState, useEffect } from "react";

/**
 * useCountryStateCity — lazy-load the heavy country-state-city library on
 * mount instead of parsing it in the critical path. Returns null until the
 * dynamic import resolves.
 */
export function useCountryStateCity() {
  const [csc, setCsc] = useState(null);
  useEffect(() => {
    let cancelled = false;
    import("country-state-city").then((mod) => {
      if (!cancelled) setCsc(mod);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return csc;
}
