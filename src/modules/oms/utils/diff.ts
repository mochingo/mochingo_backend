export type Changes = Record<string, { from: unknown; to: unknown }>;

/** What changed between two plain objects, for the audit trail. */
export const diff = (before: Record<string, any>, after: Record<string, any>, fields: string[]): Changes => {
    const out: Changes = {};
    for (const f of fields) {
        const from = before[f] ?? null;
        const to = after[f] ?? null;
        if (JSON.stringify(from) !== JSON.stringify(to)) out[f] = { from, to };
    }
    return out;
};
