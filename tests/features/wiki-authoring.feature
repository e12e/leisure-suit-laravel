Feature: Real wiki authoring, content separation, wikilinks, backlinks, and revision history
  As a wiki author in LSL Blog & Wiki
  I want content models separated from room fixtures, unique slugs enforced, markdown links rendered safely, and edits recorded as revisions
  So I can author an interlinked wiki cleanly in both Browse and Adventure modes

  Scenario: Content kinds are separated from stage fixtures in Blog & Wiki
    Given the "blog-wiki" world is started
    Then content items include "Rulebook Reference" and "Racket Dispatch"
    And stage fixtures exclude "The Author Badge" and "Ada" and "The Table-of-Contents" from content items

  Scenario: Updating a WikiPage requires auth badge and records revision history
    Given the "blog-wiki" world is started
    When I update "rulebook-reference" with slug "rulebook-lifecycle" and body "v2 content"
    Then the last response status is 401
    When I run command "take author badge"
    And I run command "use author badge"
    And I update "rulebook-reference" with body "## Updated Rulebooks\nLinks to [[Filesystem Routing Guide]]."
    Then the last response status is 200
    And "rulebook-reference" has 1 recorded revision
    And backlinks to "routing-guide" include "rulebook-reference"

  Scenario: Duplicate unique slug on WikiPage creation is rejected with 422
    Given the "blog-wiki" world is started
    When I run command "take author badge"
    And I run command "use author badge"
    And I create a "wikipage" named "Duplicate Guide" with slug "routing-guide" and body "Conflict"
    Then the last response status is 422
    And the last message contains "already in use"
