export function cargoVoyageMarker(runId: string): string {
  return `CorpBot cargo · ${runId}`;
}

export function cargoForumContent(body: string, runId: string): string {
  const marker = cargoVoyageMarker(runId);
  return body.includes(marker) ? body : `${body}\n${marker}`;
}

export function cargoEventMarker(eventKey: string): string {
  return `CorpBot cargo event · ${eventKey}`;
}

export function cargoEventContent(body: string, eventKey: string): string {
  const marker = cargoEventMarker(eventKey);
  return body.includes(marker) ? body : `${body}\n${marker}`;
}
