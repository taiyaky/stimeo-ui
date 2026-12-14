# frozen_string_literal: true

require "digest"
require "fileutils"
require "json"
require "pathname"
require "tmpdir"
require "rails/generators/base"
require "stimeo/ui"

module Stimeo
  module Generators
    # `bin/rails generate stimeo:install`
    #
    # Sets up an importmap-rails app to use Stimeo UI without npm:
    #   1. vendors the gem's prebuilt JS into vendor/javascript/stimeo/
    #   2. pins "stimeo-ui" in config/importmap.rb
    #   3. registers the "stimeo-ui" entry point's controllers (registerStimeo) with the
    #      app's Stimulus application (app/javascript/controllers/stimeo.js); the
    #      positioning and cable subpaths stay opt-in: their pins and registrations
    #      are written commented out in config/importmap.rb and controllers/stimeo.js
    #
    # Re-running is safe: the vendor copy is refreshed in place, while pins
    # and imports are only appended when missing — so after a gem update you
    # just run the generator again to pick up the new JS.
    class InstallGenerator < Rails::Generators::Base
      source_root File.expand_path("templates", __dir__)

      VENDOR_DIR = "vendor/javascript/stimeo"

      INSPECTOR_DIR = "vendor/stimeo/inspector"

      def copy_dist
        source = Pathname.new(Stimeo::UI.dist_dir)
        vendor = destination_pathname.join(VENDOR_DIR)
        inspector = destination_pathname.join(INSPECTOR_DIR)
        packaged = Pathname.new(Stimeo::UI.inspector_dir)
        manifest = packaged.join("manifest.json")
        proof = packaged.join("install-proof.json")

        Dir.mktmpdir(".stimeo-install-", destination_root) do |stage|
          staged = Pathname.new(stage).join("javascript")
          staged.mkpath
          copy_browser_javascript(source, staged)
          # An unpackaged source checkout may have no installation proof.
          verified = manifest.exist? || proof.exist?
          staged_manifest = Pathname.new(stage).join("manifest.json")
          staged_proof = Pathname.new(stage).join("install-proof.json")
          if verified
            FileUtils.cp(manifest, staged_manifest) if manifest.file?
            FileUtils.cp(proof, staged_proof) if proof.file?
            verify_payload(staged, staged_manifest, staged_proof)
          end

          # Remove the proof first and install it last so mixed files cannot appear verified.
          FileUtils.rm_f(inspector.join("install-proof.json"))
          FileUtils.rm_rf(vendor)
          vendor.dirname.mkpath
          FileUtils.mv(staged, vendor)

          if verified
            inspector.mkpath
            FileUtils.cp(staged_manifest, inspector.join("manifest.json"))
            File.rename(staged_proof, inspector.join("install-proof.json"))
          end
        end
        say_status :vendor, "#{VENDOR_DIR} (prebuilt JS from the stimeo-ui gem)"
      end

      def pin_importmap
        importmap = destination_pathname.join("config/importmap.rb")
        unless importmap.exist?
          say_status :skip, "config/importmap.rb not found — this generator targets " \
                            "importmap-rails; with a JS bundler use `npm install stimeo-ui` " \
                            "instead (see the README)", :yellow
          return
        end

        if importmap.read.include?('pin "stimeo-ui"')
          say_status :identical, "config/importmap.rb (stimeo-ui already pinned)", :blue
        else
          append_to_file "config/importmap.rb", <<~RUBY

            # Stimeo UI (vendored by `rails g stimeo:install`)
            pin "stimeo-ui", to: "stimeo/index.js"
            # Opt-in positioning module — also pin @floating-ui/dom if you enable it:
            # pin "stimeo-ui/positioning", to: "stimeo/positioning/index.js"
            # Opt-in cable module — also pin @rails/actioncable if you enable it:
            # pin "stimeo-ui/cable", to: "stimeo/cable/index.js"
            # pin "@rails/actioncable", to: "actioncable.esm.js"
          RUBY
        end
      end

      def register_controllers
        # Only create it the first time. The file is "safe to edit"; re-running
        # the generator must not clobber a user's customised registration.
        registration = destination_pathname.join("app/javascript/controllers/stimeo.js")
        if registration.exist?
          say_status :identical, "app/javascript/controllers/stimeo.js (kept your edits)", :blue
        else
          copy_file "stimeo.js", "app/javascript/controllers/stimeo.js"
        end

        index = destination_pathname.join("app/javascript/controllers/index.js")
        if !index.exist?
          say_status :action_required, 'add `import "controllers/stimeo"` wherever your ' \
                                       "Stimulus application boots", :yellow
        elsif index.read.include?("controllers/stimeo")
          say_status :identical, "controllers/index.js (already imports controllers/stimeo)", :blue
        else
          append_to_file "app/javascript/controllers/index.js", <<~JS
            import "controllers/stimeo"
          JS
        end
      end

      def show_next_steps
        say <<~MSG

          Stimeo UI is installed. Drive components from HTML alone, e.g.:

            <div data-controller="stimeo--dropdown">
              <button data-stimeo--dropdown-target="trigger"
                      data-action="click->stimeo--dropdown#toggle">Menu</button>
              <div data-stimeo--dropdown-target="menu" hidden>...</div>
            </div>

          Docs: https://github.com/taiyaky/stimeo-ui
        MSG
      end

      private

      def copy_browser_javascript(source, destination)
        Dir[source.join("**/*.js").to_s].each do |file|
          relative = Pathname.new(file).relative_path_from(source)
          next if relative.to_s.start_with?("inspector/")

          target = destination.join(relative)
          target.dirname.mkpath
          FileUtils.cp(file, target)
        end
      end

      def verify_payload(staged, manifest, proof)
        data = JSON.parse(proof.read)
        manifest_bytes = manifest.binread
        metadata = JSON.parse(manifest_bytes)
        unless data.is_a?(Hash) && metadata.is_a?(Hash)
          raise Thor::Error, "The packaged Stimeo UI Inspector data is invalid"
        end

        version = metadata.fetch("packageVersion")
        files = Dir[staged.join("**/*.js").to_s].to_h do |file|
          relative = Pathname.new(file).relative_path_from(staged).to_s
          [relative, Digest::SHA256.file(file).hexdigest]
        end

        return if data.fetch("schemaVersion") == 1 &&
          data.fetch("packageVersion") == version &&
          data.fetch("manifestSha256") == Digest::SHA256.hexdigest(manifest_bytes) &&
          files.key?("index.js") && data.fetch("javascript") == files

        raise Thor::Error, "The packaged Stimeo UI JavaScript and Inspector data do not match"
      rescue Errno::ENOENT, JSON::ParserError, KeyError, TypeError
        raise Thor::Error, "The packaged Stimeo UI Inspector data is incomplete or invalid"
      end

      # Base directory for file operations outside the Rails generator actions.
      def destination_pathname
        Pathname.new(destination_root)
      end
    end
  end
end
