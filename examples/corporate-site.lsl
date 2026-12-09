#lang lsl

Title is "Alder & Co. Systems".
Subtitle is "Deterministic Software Engineering".
Deploy as web only with design "corporate-swiss".
Template is "corporate-page".
Include "corporate-site".

Slot "footer-extra" is "<p>Alder &amp; Co. Systems · Seattle &amp; Oslo</p>".

About Page is a Page in Home with title "About Alder & Co." and slug "about" and body """
# About Alder & Co.

Alder & Co. Systems builds deterministic compilers, static publishing pipelines,
and auditable operational software for distributed engineering teams.

- Spec-driven architecture compiled to portable edge and static targets
- Zero-runtime-dependency HTML5 output with revision history
""" and published true.

Advisory Service is a Service in Home with title "Architecture Advisory" and slug "advisory" and summary "Deterministic systems review and migration planning." and price-note "Fixed-scope engagement" and published true.
