# frozen_string_literal: true

require_relative "ui/version"

module Stimeo
  # The gem provides the browser JavaScript, Inspector data, and the
  # `stimeo:install` generator for importmap-rails applications.
  module UI
    # Gem root — inside the packaged gem, dist/ sits alongside lib/.
    ROOT = File.expand_path("../..", __dir__)

    # The prebuilt JS payload shipped inside the gem.
    def self.dist_dir
      File.join(ROOT, "dist")
    end

    def self.inspector_dir
      File.join(ROOT, "rails-inspector")
    end
  end
end
