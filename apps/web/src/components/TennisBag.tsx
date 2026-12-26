"use client";

import { Button, Input, Text } from "@courtside/ui/web";
import { useState, type FormEvent } from "react";
import { Confirm, Feedback, Panel, ResourceNotice, SelectField, useResource } from "./Phase2";

type Racket = { id: string; name: string; strings: string; tension: string; unit: string };

function readRackets(key: string): Racket[] {
  return JSON.parse(localStorage.getItem(key) ?? "[]");
}

export function TennisBag({ userId }: { userId: string }) {
  const storageKey = `courtside:tennis-bag:${userId}`;
  const stored = useResource(async () => readRackets(storageKey), storageKey);
  const [saved, setSaved] = useState<Racket[]>();
  const [editor, setEditor] = useState<Racket | "new">();
  const [removing, setRemoving] = useState<Racket>();
  const [error, setError] = useState("");
  const rackets = saved ?? stored.data;

  function write(update: (latest: Racket[]) => Racket[]) {
    try {
      const next = update(readRackets(storageKey));
      localStorage.setItem(storageKey, JSON.stringify(next));
      setSaved(next);
      setEditor(undefined);
      setRemoving(undefined);
      setError("");
    } catch {
      setError("Your racket change couldn’t be saved on this device.");
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!rackets) return;
    const data = new FormData(event.currentTarget);
    const name = String(data.get("racket")).trim();
    if (!name) { setError("Enter a racket name."); return; }
    const racket = {
      id: editor && editor !== "new" ? editor.id : crypto.randomUUID(), name, strings: String(data.get("strings")).trim(),
      tension: String(data.get("tension")), unit: String(data.get("unit")),
    };
    write((latest) => editor === "new" ? [...latest, racket] : latest.map((item) => item.id === racket.id ? racket : item));
  }

  const current = editor === "new" ? undefined : editor;
  return <Panel>
    <Text variant="heading">Virtual tennis bag</Text>
    <Text>Rackets are saved on this device only.</Text>
    <ResourceNotice resource={stored} loading="Loading rackets…" error="We couldn’t read the bag on this device." />
    {rackets?.length === 0 && <Text>No rackets yet. Add one to track your strings.</Text>}
    {rackets?.map((item) => <div className="cs-stack" key={item.id}>
      <Text variant="subheading">{item.name}</Text>
      {(item.strings || item.tension) && <Text>{[item.strings, item.tension && `${item.tension} ${item.unit}`].filter(Boolean).join(" · ")}</Text>}
      {!editor && <div className="cs-row">
        <Button variant="secondary" aria-label={`Edit racket: ${item.name}`} onPress={() => setEditor(item)}>Edit racket</Button>
        <Button variant="ghost" aria-label={`Remove racket: ${item.name}`} onPress={() => setRemoving(item)}>Remove racket</Button>
      </div>}
    </div>)}
    {rackets && !editor && <div><Button variant="secondary" onPress={() => setEditor("new")}>Add racket</Button></div>}
    {editor && <form className="cs-stack" aria-label="Edit racket" onSubmit={save}>
      <div className="cs-grid">
        <Input label="Racket" name="racket" defaultValue={current?.name ?? ""} required />
        <Input label="String" name="strings" defaultValue={current?.strings ?? ""} />
        <label className="cs-field">Tension<input name="tension" type="number" min="0" step="any" defaultValue={current?.tension ?? ""} /></label>
        <SelectField label="Unit" name="unit" options={["lb", "kg"]} defaultValue={current?.unit ?? "lb"} />
      </div>
      <div className="cs-row"><Button type="submit">Save racket</Button><Button variant="ghost" onPress={() => { setEditor(undefined); setError(""); }}>Cancel</Button></div>
    </form>}
    <Feedback error={removing ? undefined : error} />
    {removing && <Confirm title="Remove this racket?" confirm="Remove racket" onClose={() => { setRemoving(undefined); setError(""); }}
      onConfirm={() => write((latest) => latest.filter((item) => item.id !== removing.id))}>
      <Text>{removing.name} will be removed from this device.</Text><Feedback error={error} />
    </Confirm>}
  </Panel>;
}
