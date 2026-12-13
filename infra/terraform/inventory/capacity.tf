# All disk budgets are incremental allocations on one observed filesystem.
# Existing bytes, including existing PROD data, already reduce disk_free_mib.
variable "host_capacity" {
  description = "Measured single-VPS capacity; disk free is measured at the approved common storage root, not total disk size."
  type = object({
    cpu_millis    = number
    memory_mib    = number
    disk_free_mib = number
  })
  nullable = false

  validation {
    condition = alltrue([
      for value in values(var.host_capacity) :
      try(value > 0 && value == floor(value) && value <= 1000000000, false)
    ])
    error_message = "Host capacity must contain positive integer CPU millicores and MiB values."
  }
}

variable "resource_budgets" {
  description = "Explicit total CPU/RAM and additional disk allocations, including shared services and unallocated headroom. No swap or overcommit is counted."
  type = map(object({
    cpu_millis      = number
    memory_mib      = number
    data_growth_mib = number
    backups_mib     = number
    logs_mib        = number
  }))
  nullable = false

  validation {
    condition     = toset(keys(var.resource_budgets)) == toset(["development", "staging", "production", "shared", "headroom"])
    error_message = "Budget DEV, STAGE, PROD, shared services and reserved headroom separately."
  }

  validation {
    condition = alltrue([
      for name, budget in var.resource_budgets : try(
        alltrue([for value in values(budget) : value >= 0 && value == floor(value) && value <= 1000000000]) &&
        budget.cpu_millis > 0 && budget.memory_mib > 0 &&
        budget.data_growth_mib > 0 &&
        (contains(["shared", "headroom"], name) || (budget.backups_mib > 0 && budget.logs_mib > 0)),
        false
      )
    ])
    error_message = "All budgets require positive CPU/RAM and disk headroom; environment budgets must include backups and logs."
  }

  validation {
    condition = try(
      sum([for budget in values(var.resource_budgets) : budget.cpu_millis]) <= var.host_capacity.cpu_millis &&
      sum([for budget in values(var.resource_budgets) : budget.memory_mib]) <= var.host_capacity.memory_mib &&
      sum([for budget in values(var.resource_budgets) : budget.data_growth_mib + budget.backups_mib + budget.logs_mib]) <= var.host_capacity.disk_free_mib,
      false
    )
    error_message = "Combined contour, shared-service and headroom budgets exceed the measured single-VPS capacity."
  }
}

output "nonproduction_app_limit_ceiling" {
  description = "Upper bounds from total contour budgets, NOT automatic app limits: allocate a separate share to media and other services before setting target.json."
  value = {
    for name in ["development", "staging"] : name => {
      cpu_millis = var.resource_budgets[name].cpu_millis
      memory_mib = var.resource_budgets[name].memory_mib
    }
  }
}

output "remaining_capacity" {
  description = "Unallocated capacity beyond the separately budgeted headroom."
  value = {
    cpu_millis    = var.host_capacity.cpu_millis - sum([for budget in values(var.resource_budgets) : budget.cpu_millis])
    memory_mib    = var.host_capacity.memory_mib - sum([for budget in values(var.resource_budgets) : budget.memory_mib])
    disk_free_mib = var.host_capacity.disk_free_mib - sum([for budget in values(var.resource_budgets) : budget.data_growth_mib + budget.backups_mib + budget.logs_mib])
  }
}
