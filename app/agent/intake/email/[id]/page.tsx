import ClientPage from "./client";

// Flight Intake v2: the original email of one request, in a window of its own (opened by the request page with
// window.open, so it can be moved to a second screen and resized). Bare: no portal shell (components/portal/Shell.tsx).
export const dynamic = "force-dynamic";

export default function Page({ params }: { params: { id: string } }) {
  return <ClientPage id={params.id} />;
}
