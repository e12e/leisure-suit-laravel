#lang lsl

Title is "Northwind Engineering Handbook".
Subtitle is "Architecture decisions, platform standards, and operational runbooks".
Deploy as web only with design "corporate-wiki".
Template is "wiki-handbook".
Include "wiki".
Include "terminal".

Home is a section at "/" using landing layout.
Architecture is a section at "/architecture" using sidebar-toc layout.
Runbooks is a section at "/runbooks" using sidebar-toc layout.

Overview is a WikiPage in Home with slug "overview" and title "Overview" and body """
# Engineering Handbook

Welcome to the Northwind engineering handbook.

- Read [[Runtime Topology]] for edge and static deployment targets.
- Follow [[Incident Response]] during production on-call rotations.
- Browse the bundled [LSL Tutorial Handbook](lsl://world/webapp-tutorial/wiki) for `#lang lsl` patterns.
""" and published true.

Runtime Topology is a WikiPage in Architecture with slug "runtime-topology" and title "Runtime Topology" and body """
# Runtime Topology

All public handbooks compile from pure `#lang lsl` specifications into deterministic IR.
Edge SSR renders versioned HTML5 pages bound with [[Overview]] navigation.
""" and published true.

Incident Response is a WikiPage in Runbooks with slug "incident-response" and title "Incident Response" and body """
# Incident Response

1. Verify edge health metrics before mutating routing rules.
2. Link postmortems back to [[Runtime Topology]].
""" and published true.
