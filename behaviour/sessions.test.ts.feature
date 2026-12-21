Feature: Terminal sessions

  @UC-TERMINAL-13
  Scenario: I exceed the session limit
    When I exceed the session limit
    Then the least recently shown session is evicted
