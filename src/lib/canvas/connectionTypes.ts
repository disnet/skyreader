/**
 * The kinds of connection, taken from Semble (network.cosmik.connection's
 * connectionType) so a connection shared there means the same thing.
 * Whether a kind is directed shows in the outline (lines on the canvas have no arrowheads).
 */

export interface ConnectionType {
  value: string;
  name: string;
  directed: boolean;
  /** Line and label colour on the canvas. */
  color: string;
  group: 'argue' | 'build' | 'alike';
}

export const CONNECTION_TYPES: ConnectionType[] = [
  { value: 'SUPPORTS', name: 'Supports', directed: true, color: '#2f9e6a', group: 'argue' },
  { value: 'OPPOSES', name: 'Opposes', directed: true, color: '#d03f57', group: 'argue' },
  { value: 'ADDRESSES', name: 'Addresses', directed: true, color: '#c47f0e', group: 'argue' },
  { value: 'LEADS_TO', name: 'Leads to', directed: true, color: '#4a63f5', group: 'build' },
  { value: 'EXPLAINER', name: 'Explainer', directed: true, color: '#8256e0', group: 'build' },
  { value: 'SUPPLEMENT', name: 'Supplement', directed: true, color: '#0e94a5', group: 'build' },
  { value: 'REFERENCES', name: 'References', directed: true, color: '#5f6b80', group: 'build' },
  { value: 'RELATED', name: 'Related', directed: false, color: '#7d8699', group: 'alike' },
  { value: 'HELPFUL', name: 'Helpful', directed: false, color: '#cf4a93', group: 'alike' },
  { value: 'SAME_AS', name: 'Same as', directed: false, color: '#4f5bd5', group: 'alike' },
];

export const TYPE_GROUPS: { id: ConnectionType['group']; name: string }[] = [
  { id: 'argue', name: 'Argument' },
  { id: 'build', name: 'Builds on' },
  { id: 'alike', name: 'Alike' },
];

const byValue = new Map(CONNECTION_TYPES.map((t) => [t.value, t]));

export const connectionType = (value: string | undefined) => (value ? byValue.get(value) : undefined);

/** What a connection shows on the canvas: its own label, else its type's name. */
export function edgeText(e: { label?: string; connectionType?: string }): string | undefined {
  return e.label?.trim() || connectionType(e.connectionType)?.name;
}

/** Whether to draw an arrowhead. Untyped and unknown kinds keep the arrow they always had. */
export const isDirected = (e: { connectionType?: string }) => connectionType(e.connectionType)?.directed ?? true;

/** The colour to draw it in, or undefined for the plain edge colour. */
export const edgeColor = (e: { connectionType?: string }) => connectionType(e.connectionType)?.color;
