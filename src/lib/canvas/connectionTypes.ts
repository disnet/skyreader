/**
 * The kinds of connection, taken from Semble (network.cosmik.connection's
 * connectionType) so a connection shared there means the same thing.
 * Undirected kinds are drawn without an arrowhead.
 */

export interface ConnectionType {
  value: string;
  name: string;
  directed: boolean;
}

export const CONNECTION_TYPES: ConnectionType[] = [
  { value: 'SUPPORTS', name: 'Supports', directed: true },
  { value: 'OPPOSES', name: 'Opposes', directed: true },
  { value: 'ADDRESSES', name: 'Addresses', directed: true },
  { value: 'LEADS_TO', name: 'Leads to', directed: true },
  { value: 'EXPLAINER', name: 'Explainer', directed: true },
  { value: 'SUPPLEMENT', name: 'Supplement', directed: true },
  { value: 'REFERENCES', name: 'References', directed: true },
  { value: 'RELATED', name: 'Related', directed: false },
  { value: 'HELPFUL', name: 'Helpful', directed: false },
  { value: 'SAME_AS', name: 'Same as', directed: false },
];

const byValue = new Map(CONNECTION_TYPES.map((t) => [t.value, t]));

export const connectionType = (value: string | undefined) => (value ? byValue.get(value) : undefined);

/** What a connection shows on the canvas: its own label, else its type's name. */
export function edgeText(e: { label?: string; connectionType?: string }): string | undefined {
  return e.label?.trim() || connectionType(e.connectionType)?.name;
}

/** Whether to draw an arrowhead. Untyped and unknown kinds keep the arrow they always had. */
export const isDirected = (e: { connectionType?: string }) => connectionType(e.connectionType)?.directed ?? true;
