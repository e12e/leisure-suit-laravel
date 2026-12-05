Feature: Adventure and underlying application state synchronization
  As a user exploring Adventure mode across domains
  I want contextual SCUMM verbs and in-world inspection tied directly to content schemas
  So Adventure mode and the underlying web app act as one unified system

  Scenario: Blog & Wiki exposes content schemas cleanly during Adventure exploration
    Given the "blog-wiki" world is started
    When I run command "east"
    And I run command "examine rulebook reference"
    Then the last response status is 200
    And the transcript message does not contain "[name:"
    And the transcript message does not contain "{"
    And content items include "Rulebook Reference" and "Racket Dispatch"
