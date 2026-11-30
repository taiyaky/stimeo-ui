# frozen_string_literal: true

require_relative "lib/stimeo/ui/version"

Gem::Specification.new do |spec|
  spec.name = "stimeo-ui"
  spec.version = Stimeo::UI::VERSION
  spec.authors = ["Stimeo Labs"]
  spec.summary = "Headless Stimulus UI framework for Ruby on Rails."
  spec.description =
    "Behavior-only, accessible UI primitives for Rails: WAI-ARIA state, keyboard " \
    "interaction, focus management and Turbo resilience as data-attribute-driven " \
    "Stimulus controllers, with no CSS. Ships the prebuilt stimeo-ui JS and a " \
    "`stimeo:install` generator that vendors it into an importmap-rails app."
  spec.homepage = "https://stimeo-labs.com"
  spec.license = "MIT"
  spec.required_ruby_version = ">= 3.1"

  # `homepage` points at the demo/docs site (funnels RubyGems visitors there).
  # The code/issue/changelog/docs links use distinct URIs so every metadata key
  # stays unique — `gem build` warns on duplicate URIs.
  repo = "https://github.com/taiyaky/stimeo-ui"
  spec.metadata["source_code_uri"] = repo
  spec.metadata["bug_tracker_uri"] = "#{repo}/issues"
  spec.metadata["changelog_uri"] = "#{repo}/blob/main/CHANGELOG.md"
  spec.metadata["documentation_uri"] = "#{spec.homepage}/components"
  spec.metadata["rubygems_mfa_required"] = "true"


  # The gem distributes prebuilt browser JS — no .d.ts/.map (those stay
  # on npm for bundler users) and no dist/inspector/ (the Node CLI; the generator
  # excludes it from the vendor copy, so keep it out of the payload too). An
  # empty dist/ would produce a gem whose generator vendors nothing, so fail the
  # build loudly instead.
  dist_files = Dir["dist/**/*.js"].select { |f| File.file?(f) }
                                  .reject { |f| f.start_with?("dist/inspector/") }
  if dist_files.empty?
    raise "stimeo-ui.gemspec: dist/ has no JS — run `bun run build` before `gem build`"
  end

  inspector_files = %w[rails-inspector/manifest.json rails-inspector/install-proof.json]
  unless inspector_files.all? { |f| File.file?(f) }
    raise "stimeo-ui.gemspec: missing Rails Inspector data — run `bun run build` in the public tree"
  end

  spec.files = Dir["lib/**/*"].select { |f| File.file?(f) } +
               dist_files + inspector_files + ["LICENSE", "README.md", "CHANGELOG.md"]
  spec.require_paths = ["lib"]

  # Rails 7–8 (the generator API used here is stable across them); widen the
  # upper bound after testing the gem against a future Rails major.
  spec.add_dependency "railties", ">= 7.0", "< 9"
end
