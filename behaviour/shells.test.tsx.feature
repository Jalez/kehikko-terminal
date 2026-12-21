Feature: Terminal shells

  @UC-TERMINAL-1
  Scenario: I open Terminal on its own
    When I open Terminal on its own
    Then a shell starts at home

  @UC-TERMINAL-2
  Scenario: I open a project shell
    When I open a project shell
    Then it starts in the project folder

  @UC-TERMINAL-3
  Scenario: I return to a project
    When I return to a project
    Then my existing session reappears

  @UC-TERMINAL-4
  Scenario: I use New shell from the header
    When I use New shell from the header
    Then it is available only after the shell ends

  @UC-TERMINAL-5
  Scenario: I start a new shell after a rename
    When I start a new shell after a rename
    Then it opens in the renamed folder

  @UC-TERMINAL-6
  Scenario: I retry from the footer
    When I retry from the footer
    Then Terminal checks the server again

  @UC-TERMINAL-7
  Scenario: I check the running shell
    When I check the running shell
    Then the footer reports activity and location

  @UC-TERMINAL-8
  Scenario: I switch between spaces
    When I switch between spaces
    Then their shells stay separate and open

  @UC-TERMINAL-9
  Scenario: I toggle Project shell in a space
    When I toggle Project shell in a space
    Then I can return to the space shell
