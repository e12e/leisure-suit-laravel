Feature: The Oregon Trail (1848) full historical progression
  As an emigrant leader on the 1848 Oregon Trail
  I want rulebook guards and supply mutations to guide my wagon from Missouri to Oregon
  So every historical landmark works end to end across #lang lsl rules and relations

  Scenario: Outfitting wagon, crossing landmarks, and reaching Willamette Valley
    Given the world "oregon-trail" is loaded at "/independence"
    And the player is not authenticated
    When the player attempts "west"
    Then the response status is 401
    And the current route is "/independence"
    When the player runs "take oxen yoke"
    And the player runs "use oxen yoke"
    And the player runs "west"
    Then the current route is "/kansas-river"
    When the player attempts "west"
    Then the response status is 401
    When the pioneer follows "take ferry ticket", "use ferry ticket", "west"
    Then the current route is "/chimney-rock"
    When the player attempts "west"
    Then the response status is 401
    When the pioneer follows "take medicine kit", "use medicine kit", "west"
    Then the current route is "/fort-laramie"
    When the player attempts "west"
    Then the response status is 401
    When the pioneer follows "take winter coats", "use winter coats", "west", "west"
    Then the current route is "/willamette-valley"
    And talking to "homestead-clerk" mentions "2,040 miles"
    When the player creates a Supply item "Hardtack"
    Then the response status is 201
    And the structured scene includes relation "wagoncargo"
