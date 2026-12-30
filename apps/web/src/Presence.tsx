/**
 * Who else has this note open now (live notes): a small coloured circle each, in the colour of their
 * cursor. From the awareness each editor shares through the live connection, so it empties by itself
 * when they leave or lose their connection.
 */
import { useEffect, useState } from "react";
import type { HocuspocusProvider } from "@hocuspocus/provider";
import { Tip } from "./ui";

export interface Person {
  id: string;
  name: string;
  color: string;
}
const MOST = 3;

/** The other people in the note (someone on two devices is one person; your own devices aren't listed). */
export function othersIn(states: Iterable<{ user?: Partial<Person> }>, me: string): Person[] {
  const people = new Map<string, Person>();
  for (const { user } of states) {
    // Colours go into a style: only plain ones, as they come from other people's devices.
    if (!user?.id || user.id === me || !/^#[0-9a-f]{6}$/i.test(user.color ?? "")) continue;
    people.set(user.id, { id: user.id, name: String(user.name || "Someone").slice(0, 60), color: user.color! });
  }
  return [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function useOthers(provider: HocuspocusProvider | null, me: string): Person[] {
  const [people, setPeople] = useState<Person[]>([]);
  useEffect(() => {
    const awareness = provider?.awareness;
    if (!awareness) return;
    const read = () => {
      const next = othersIn(awareness.getStates().values(), me);
      // Every cursor move ends up here: only a change of people draws again.
      setPeople((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next));
    };
    read();
    awareness.on("change", read);
    return () => awareness.off("change", read);
  }, [provider, me]);
  return people;
}

export function Presence({ people }: { people: Person[] }) {
  if (!people.length) return null;
  const names = people.map((p) => p.name).join(", ");
  return (
    <Tip label={`${names} ${people.length === 1 ? "is" : "are"} here now`} side="bottom">
      <span className="presence" role="img" aria-label={`Here now: ${names}`}>
        {people.slice(0, MOST).map((p) => (
          <i key={p.id} style={{ backgroundColor: p.color }}>
            {p.name.slice(0, 1).toUpperCase()}
          </i>
        ))}
        {people.length > MOST && <i className="more">+{people.length - MOST}</i>}
      </span>
    </Tip>
  );
}
