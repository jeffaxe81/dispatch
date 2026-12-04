import { lazy, Suspense, type ComponentProps } from "react";
const Map = lazy(() => import("./LeafletOperationalMap"));
export default function LazyLeafletOperationalMap(props: ComponentProps<typeof Map>) {
  return <Suspense fallback={<p role="status">Carregando mapa…</p>}><Map {...props} /></Suspense>;
}
