"use client";

import dynamic from "next/dynamic";

const Window = dynamic(() => import("@/components/agent/intake/v2-email-window"), { ssr: false });
export default function ClientPage({ id }: { id: string }) { return <Window id={id} />; }
