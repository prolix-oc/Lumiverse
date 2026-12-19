export type CharxExportProgress =
  | { phase: "preparing" }
  | { phase: "collecting_assets"; completed: number; total: number }
  | { phase: "compressing" }
  | { phase: "complete"; bytes: number }
  | { phase: "failed"; error: string };
