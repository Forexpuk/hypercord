terraform {
  required_version = ">= 1.6.0, < 2.0.0"
}

variable "environments" {
  description = "Non-secret inventory of three logical environments on one VPS."
  type = map(object({
    hostname   = string
    host_id    = string
    state_key  = string
    network_id = string
  }))
  nullable = false

  validation {
    condition     = toset(keys(var.environments)) == toset(["development", "staging", "production"])
    error_message = "Exactly development, staging and production must be inventoried."
  }

  validation {
    condition = alltrue([
      for env in values(var.environments) : try(
        env.hostname == lower(env.hostname) &&
        can(regex("^([a-z0-9]([a-z0-9-]*[a-z0-9])?\\.)+[a-z0-9]([a-z0-9-]*[a-z0-9])?$", env.hostname)) &&
        alltrue([for id in [env.host_id, env.state_key, env.network_id] : id != "" && trimspace(id) == id]),
        false
      )
    ])
    error_message = "Use canonical lower-case hostnames and nonempty, trimmed inventory identifiers."
  }

  validation {
    condition     = length(distinct([for env in values(var.environments) : try(env.host_id, "")])) == 1
    error_message = "All three environments must refer to the same VPS."
  }

  validation {
    condition = alltrue([
      for field in ["hostname", "state_key", "network_id"] :
      length(distinct([for env in values(var.environments) : try(lower(env[field]), "")])) == length(var.environments)
    ])
    error_message = "Hostnames, state keys and network identities must not be shared across environments."
  }
}
