Feature: Where in the World Is Larry? global geography pursuit
  As an ACME detective chasing Leisure Suit Larry overseas
  I want clue verification rules and geography hints to unlock each flight segment
  So I can pursue Larry from San Francisco through Paris, Tokyo, and Cairo to Oslo

  Scenario: Tracing geography clues and apprehending Larry in Oslo
    Given the world "where-is-larry" is loaded at "/hq"
    And the player is not authenticated
    When the player runs "east"
    Then the current route is "/paris"
    When the player attempts "east"
    Then the response status is 401
    When the detective follows "take bistro receipt", "use bistro receipt", "east"
    Then the current route is "/tokyo"
    When the player attempts "south"
    Then the response status is 401
    When the detective follows "take shinkansen stub", "use shinkansen stub", "south"
    Then the current route is "/cairo"
    When the player attempts "west"
    Then the response status is 401
    When the detective follows "take interpol warrant", "use interpol warrant", "west"
    Then the current route is "/oslo"
    And talking to "leisure-suit-larry" confirms capture in "Oslo"
