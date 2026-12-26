"use client";

import { Button, Input, Text } from "@courtside/ui/web";
import { useId, useState, type FormEvent } from "react";
import { api, type ActivitySession } from "@/lib/api";
import { useFeedWrite } from "./feedState";
import { Feedback, localDate, Panel, StepTitle } from "./Phase2";

function optionalMetric(value: string) {
  return value === "" ? null : Number(value);
}

function validMetric(value: number | null) {
  return value === null || (Number.isSafeInteger(value) && value >= 0);
}

export function SessionLog({ onSaved, onClose }: { onSaved: (session: ActivitySession) => void; onClose: () => void }) {
  const [date, setDate] = useState(() => localDate(new Date()));
  const [start, setStart] = useState("09:00");
  const [duration, setDuration] = useState("");
  const [consent, setConsent] = useState(false);
  const [distance, setDistance] = useState("");
  const [calories, setCalories] = useState("");
  const [validate, setValidate] = useState(false);
  const [failed, setFailed] = useState(false);
  const { busy, run } = useFeedWrite();
  const timeId = useId();
  const [hour, minute] = start.split(":").map(Number);
  const startsAt = new Date(`${date}T${start}`);
  const minutes = Number(duration);
  const endsAt = new Date(startsAt.getTime() + minutes * 60_000);
  const startValid = startsAt.getHours() === hour && startsAt.getMinutes() === minute;
  const timeError = validate && !!date && !startValid;
  const durationValid = Number.isSafeInteger(minutes) && minutes > 0 && (!startValid || endsAt > startsAt);
  const distanceMeters = consent ? optionalMetric(distance) : null;
  const caloriesBurned = consent ? optionalMetric(calories) : null;
  const distanceValid = validMetric(distanceMeters);
  const caloriesValid = validMetric(caloriesBurned);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setValidate(true);
    setFailed(false);
    if (!startValid || !durationValid || !distanceValid || !caloriesValid) return;
    const input = { startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString(), distanceMeters, caloriesBurned };
    void run(input, (key) => api.createSession(input, key), onSaved, () => setFailed(true));
  }

  return <Panel>
    <StepTitle>Log a session</StepTitle>
    <form onSubmit={submit} noValidate>
      <fieldset className="cs-fieldset cs-stack" disabled={busy}>
        <div className="cs-grid">
          <Input label="Date" type="date" required value={date} onChangeText={setDate}
            error={validate && !date ? "Enter a date." : undefined} />
          <div className="cs-field">
            <label htmlFor={timeId}>Start time</label>
            <input id={timeId} type="time" required value={start} onChange={(event) => setStart(event.target.value)}
              aria-invalid={timeError || undefined} aria-describedby={timeError ? `${timeId}-zone ${timeId}-error` : `${timeId}-zone`} />
            <span id={`${timeId}-zone`}>Local time ({Intl.DateTimeFormat().resolvedOptions().timeZone})</span>
            {timeError && <span role="alert" id={`${timeId}-error`} className="cs-field-error">Enter a valid start time.</span>}
          </div>
        </div>
        <Input label="Court time in minutes" type="number" required value={duration} onChangeText={setDuration}
          helperText="Enter how long you played." error={validate && !durationValid ? "Enter court time in minutes." : undefined} />
        <label className="cs-row cs-check"><input type="checkbox" checked={consent} onChange={(event) => {
          setConsent(event.target.checked);
          if (!event.target.checked) { setDistance(""); setCalories(""); }
        }} />Include optional health metrics (distance and calories) — stored privately on your account only</label>
        {consent && <div className="cs-grid">
          <Input label="Distance (meters)" type="number" value={distance} onChangeText={setDistance}
            error={validate && !distanceValid ? "Enter a whole number of meters, zero or more." : undefined} />
          <Input label="Calories burned" type="number" value={calories} onChangeText={setCalories}
            error={validate && !caloriesValid ? "Enter a whole number of calories, zero or more." : undefined} />
        </div>}
        <Text>Only you can see this session. Logging a session does not publish to the community feed or affect Courtside Elo.</Text>
        <Feedback loading={busy ? "Saving session" : undefined} error={failed ? "We couldn't save your session." : undefined} />
        <div className="cs-row cs-cta">
          <Button type="submit" loading={busy}>{failed ? "Try again" : "Save session"}</Button>
          <Button variant="secondary" onPress={onClose}>Cancel</Button>
        </div>
      </fieldset>
    </form>
  </Panel>;
}
