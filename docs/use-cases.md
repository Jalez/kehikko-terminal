# What Terminal is for

Each use case runs in `bun test`. Its tag links to a scenario in `behaviour/`.

- **UC-TERMINAL-1** When I open Terminal on its own, a shell starts at home.

- **UC-TERMINAL-2** When I open a project shell, it starts in the project folder.

- **UC-TERMINAL-3** When I return to a project, my existing session reappears.

- **UC-TERMINAL-4** When I use New shell from the header, it is available only after the shell ends.

- **UC-TERMINAL-5** When I start a new shell after a rename, it opens in the renamed folder.

- **UC-TERMINAL-6** When I retry from the footer, Terminal checks the server again.

- **UC-TERMINAL-7** When I check the running shell, the footer reports activity and location.

- **UC-TERMINAL-8** When I switch between spaces, their shells stay separate and open.

- **UC-TERMINAL-9** When I toggle Project shell in a space, I can return to the space shell.

- **UC-TERMINAL-10** When I search the visible terminal, the visible emulator receives the search.

- **UC-TERMINAL-11** When I resize a terminal through a moving layout, the shell follows the settled size.

- **UC-TERMINAL-12** When I type Unicode and resize a live terminal, the program receives intact input and reports its size and exit code.

- **UC-TERMINAL-13** When I exceed the session limit, the least recently shown session is evicted.
