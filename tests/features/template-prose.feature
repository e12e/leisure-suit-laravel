Feature: Natural prose formatting and template interpolation
  As a player inspecting objects in any #lang lsl world
  I want human-readable prose instead of raw debug sigils
  So that the transcript reads like an adventure game while structured data stays intact

  Scenario: Examining a drink in Lefty's Bar renders clean prose without bracket sigils
    Given the world "leftys-bar" is loaded
    And the player runs "use ID Card"
    And the player runs "west"
    When the player runs "order Drink \"Old Fashioned\""
    And the player runs "examine Old Fashioned"
    Then the response status is 200
    And the transcript message contains "Old Fashioned"
    And the transcript message does not contain "[name:"
    And the transcript message does not contain "{tab <-"
    And the structured scene includes relation "tab"

  Scenario: Custom #lang lsl rules interpolate entity properties cleanly
    Given a compiled custom world:
      """
      #lang lsl
      Title is "Template Cafe".
      A Pastry is a kind of thing.
      A Pastry has a text called name and a number called price.
      Cafe is a room at "/cafe".
      Croissant is a Pastry in Cafe with name "Butter Croissant" and price 4.
      The player starts in Cafe.
      Report examining a Pastry: say "[name of target] costs $[price of target] at [room].".
      """
    When the player runs "examine Croissant"
    Then the response status is 200
    And the transcript message contains "Butter Croissant costs $4 at Cafe."
    And the transcript message does not contain "[name:"
