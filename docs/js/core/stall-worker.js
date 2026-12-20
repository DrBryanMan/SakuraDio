import { recordDiagnostic } from "./diagnostic-log.js";

// A blocked UI thread cannot write its own report until it recovers.
let timer;
self.onmessage = ({ data }) => {
  clearTimeout(timer);
  if (!data) return;
  timer = setTimeout(() => {
    recordDiagnostic({ ...data, kind: "Немає відповіді ≥ 5 с" });
  }, 5000);
};
