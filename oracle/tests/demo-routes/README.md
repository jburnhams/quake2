# C↔TypeScript replay fixtures

These inputs are required by the adjacent original-C replay tests. They must not silently disappear into a local-only test setup. Missing required inputs are test failures. Retail PAK/BSP files and the separately built `q2game321` executable remain external integration-test dependencies. Their absence may cause explicit environmental skips; it never proves a comparison passed. The downloaded shareware PAK contains neither retail `base2.bsp` nor `bunk1.bsp`, and no substitute is used. Required replay files under this directory are different from that optional external asset: their absence is always a test failure.

- `trial-q2dq2-base2ii.q2rep.json`: the Base2II input used by the resume and paired-engine comparisons.
- `trial-q2dq2-bunk1.q2rep.json`: a **bounded legal-input candidate prefix**, selected for original-C versus TypeScript parity checks. It covers the opening/contact interval, not the complete grenade-shot reconstruction. Retain the observed camera/delta and actor initialization included in this input. Do not treat optimized commands as recovered original usercmds, or as proof of recording fidelity.
- `bunk1-resume-8s.q2rep.json`: a legal-input checkpoint fixture for resuming optimizer windows without repeating an accepted interval. It is not a validated full grenade trajectory or original-button sequence.

The embedded recordings supply recorded observations for tests that consume them. Their presence does **not** prove that candidate inputs reproduce the full recording. A passing comparison here means original C and TypeScript agree on the **same supplied commands and resulting states**, which is distinct from matching every observable in the DM2.

The embedded `bunk1.dm2` in the Bunk1 fixtures verifies against SHA-256 `d5a4534b516982b545fa4b20d6a16b950f636c5137d17a6b41f719093df7490c`.
