Feature: Terminal pty

  @UC-TERMINAL-12
  Scenario: I type Unicode and resize a live terminal
    When I type Unicode and resize a live terminal
    Then the program receives intact input and reports its size and exit code
