Feature: Terminal terminal view

  @UC-TERMINAL-10
  Scenario: I search the visible terminal
    When I search the visible terminal
    Then the visible emulator receives the search

  @UC-TERMINAL-11
  Scenario: I resize a terminal through a moving layout
    When I resize a terminal through a moving layout
    Then the shell follows the settled size
