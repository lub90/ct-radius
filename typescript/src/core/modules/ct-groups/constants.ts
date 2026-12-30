const PROBLEM_TYPE_BASE = "https://github.com/wirsindcgks/ct-pass-store/blob/main/backend/docs/problems.md#";

export const CT_GROUPS = {
    PROBLEM_TYPE_BASE,
    /**
     * Every address a ct-pass-store backend may use for its problem types. The second one is from before the repository
     * moved. Backends still send it: without it, "no entry" would count as a backend error.
     */
    PROBLEM_TYPE_BASES: [
        PROBLEM_TYPE_BASE,
        "https://github.com/lub90/ct-pass-store/blob/main/backend/docs/problems.md#"
    ]
} as const;
