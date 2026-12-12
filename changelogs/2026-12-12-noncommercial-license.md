# Non-commercial licensing model

Before: the HCL and separate MIT draft, proposed founder commercial grants and admission procedure maintained a complex commercial model. After: a single proposed HNCL-1.0 for first-party code and documentation, including the SDK and templates. Commercialisation is prohibited, attribution is mandatory, and distributed derivative works must use the same licence and provide complete corresponding source code publicly for free. Internal use, unconditional donations and independent commercial plugins remain permitted. Future project-wide relicensing requires both authors' express written consent and authority from affected rights holders; existing rights remain unaffected.

The previous draft founder agreement, governance, common-material plan and admission tooling are superseded and removed from the current tree. Historical changelog records and Git history remain intact. Third-party notices and their audit remain in place. No runtime or deployment changes other than wording in generated notice headers; no actual licence activation or authority to distribute uncleared material. All existing third-party release obligations remain.

Pending: explicit approval of the exact revised text by both authors, verified covered scope and actual contributor permissions, final publication and coordinated upstream adoption. The draft notice is retained until these conditions are met.

Local verification: new same-licence regression failed against the previous draft; 12 licensing tests and 132 repository script tests passed after replacement. All four HNCL copies are identical; third-party notice collection and packaging regressions retained. Obsolete founder-specific tests and the retired admission CLI tests were removed with their policy and implementation. Final binary/source-distribution compliance and hosted CI/Security remain unverified.


## Licence notice regression checks

Strengthen the tests of the existing draft wording without changing any licence, notice, contribution terms or covered-material decisions. Compare complete normalized paragraphs for the draft reservation, README derivative-distribution requirement, and asset exclusion notice. Check the affirmative Geist licence-text statement as well. This tolerates ordinary paragraph soft wrapping but detects the tested contradictory wording; it is not a general natural-language legal consistency check.

On head `b40440845d5d9864dd097b74a37aeff28b796210`, pre-documentation tree `c4c8c27895658bb1276d36a6e6192cfc64e9db37`, isolated negative controls showed that the old README and NOTICE assertions accepted a negation of the applicable policy, while the revised tests rejected both. Reflowing the draft notice failed the old assertion and passed the revised assertion. All three original documents were restored byte-for-byte before verification. The full repository script suite passed 132/132, including the 12 licensing tests. Diff checks passed. The exact covered-path inventory and rights-holder clearance remain separate unresolved review/adoption requirements. No legal grant is activated by these tests. No product release or deployment is included.
