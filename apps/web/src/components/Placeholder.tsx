"use client";

import { Text } from "@courtside/ui/web";
import { Panel } from "./Phase2";

export function Placeholder({ title, body }: { title: string; body: string }) {
  return <><Text variant="display">{title}</Text><Panel><Text>{body}</Text></Panel></>;
}
