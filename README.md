# claude-plugins

Plugins for [Claude Code](https://claude.com/claude-code), published as one
marketplace.

## Installing

At the prompt of a Claude Code terminal session:

```
/plugin install <plugin> --marketplace typedrat/claude-plugins
```

From a shell:

```
claude plugin install <plugin> --marketplace typedrat/claude-plugins
```

## Plugins

- [manx](plugins/manx/README.md): keeps the full output of Bash pipelines
  that end in a filter such as `tail` or `grep`, shows it live under the tool
  call, and tells Claude where it is saved. Install with
  `/plugin install manx --marketplace typedrat/claude-plugins`.

## License

Licensed under either of

- Apache License, Version 2.0 ([LICENSE-APACHE](LICENSE-APACHE))
- MIT License ([LICENSE-MIT](LICENSE-MIT))

at your option.
