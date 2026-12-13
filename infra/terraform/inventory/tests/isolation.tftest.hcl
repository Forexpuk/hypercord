variables {
  host_capacity = {
    cpu_millis    = 8000
    memory_mib    = 16384
    disk_free_mib = 65536
  }
  resource_budgets = {
    development = { cpu_millis = 1000, memory_mib = 2048, data_growth_mib = 4096, backups_mib = 4096, logs_mib = 512 }
    staging     = { cpu_millis = 1500, memory_mib = 3072, data_growth_mib = 8192, backups_mib = 8192, logs_mib = 512 }
    production  = { cpu_millis = 3000, memory_mib = 6144, data_growth_mib = 16384, backups_mib = 8192, logs_mib = 1024 }
    shared      = { cpu_millis = 1000, memory_mib = 2048, data_growth_mib = 2048, backups_mib = 0, logs_mib = 512 }
    headroom    = { cpu_millis = 1500, memory_mib = 3072, data_growth_mib = 8192, backups_mib = 0, logs_mib = 0 }
  }
  environments = {
    development = { hostname = "dev.example.test", host_id = "shared-vps", state_key = "dev", network_id = "dev-net" }
    staging     = { hostname = "stage.example.test", host_id = "shared-vps", state_key = "stage", network_id = "stage-net" }
    production  = { hostname = "prod.example.test", host_id = "shared-vps", state_key = "prod", network_id = "prod-net" }
  }
}

run "single_vps_inventory" {
  command = plan

  assert {
    condition     = output.remaining_capacity.cpu_millis == 0 && output.remaining_capacity.memory_mib == 0
    error_message = "All CPU and RAM, including headroom, must be accounted for."
  }

  assert {
    condition     = output.nonproduction_app_limit_ceiling.staging.memory_mib == 3072
    error_message = "STAGE budget ceiling changed."
  }
}

run "different_host_rejected" {
  command = plan
  variables {
    environments = {
      development = { hostname = "dev.example.test", host_id = "shared-vps", state_key = "dev", network_id = "dev-net" }
      staging     = { hostname = "stage.example.test", host_id = "other-vps", state_key = "stage", network_id = "stage-net" }
      production  = { hostname = "prod.example.test", host_id = "shared-vps", state_key = "prod", network_id = "prod-net" }
    }
  }
  expect_failures = [var.environments]
}

run "shared_state_rejected" {
  command = plan
  variables {
    environments = {
      development = { hostname = "dev.example.test", host_id = "shared-vps", state_key = "prod", network_id = "dev-net" }
      staging     = { hostname = "stage.example.test", host_id = "shared-vps", state_key = "stage", network_id = "stage-net" }
      production  = { hostname = "prod.example.test", host_id = "shared-vps", state_key = "prod", network_id = "prod-net" }
    }
  }
  expect_failures = [var.environments]
}

run "shared_network_rejected" {
  command = plan
  variables {
    environments = {
      development = { hostname = "dev.example.test", host_id = "shared-vps", state_key = "dev", network_id = "shared" }
      staging     = { hostname = "stage.example.test", host_id = "shared-vps", state_key = "stage", network_id = "shared" }
      production  = { hostname = "prod.example.test", host_id = "shared-vps", state_key = "prod", network_id = "prod-net" }
    }
  }
  expect_failures = [var.environments]
}

run "missing_environment_rejected" {
  command = plan
  variables {
    environments = {
      development = { hostname = "dev.example.test", host_id = "shared-vps", state_key = "dev", network_id = "dev-net" }
      staging     = { hostname = "stage.example.test", host_id = "shared-vps", state_key = "stage", network_id = "stage-net" }
    }
  }
  expect_failures = [var.environments]
}


run "insufficient_cpu_rejected" {
  command = plan
  variables {
    host_capacity = { cpu_millis = 7999, memory_mib = 16384, disk_free_mib = 65536 }
  }
  expect_failures = [var.resource_budgets]
}

run "insufficient_memory_rejected" {
  command = plan
  variables {
    host_capacity = { cpu_millis = 8000, memory_mib = 16383, disk_free_mib = 65536 }
  }
  expect_failures = [var.resource_budgets]
}

run "insufficient_incremental_disk_rejected" {
  command = plan
  variables {
    host_capacity = { cpu_millis = 8000, memory_mib = 16384, disk_free_mib = 1000 }
  }
  expect_failures = [var.resource_budgets]
}

run "previous_unconfirmed_small_host_is_not_assumed_sufficient" {
  command = plan
  variables {
    host_capacity = { cpu_millis = 1000, memory_mib = 2048, disk_free_mib = 25600 }
  }
  expect_failures = [var.resource_budgets]
}

run "missing_headroom_rejected" {
  command = plan
  variables {
    resource_budgets = {
      development = { cpu_millis = 1000, memory_mib = 2048, data_growth_mib = 4096, backups_mib = 4096, logs_mib = 512 }
      staging     = { cpu_millis = 1500, memory_mib = 3072, data_growth_mib = 8192, backups_mib = 8192, logs_mib = 512 }
      production  = { cpu_millis = 3000, memory_mib = 6144, data_growth_mib = 16384, backups_mib = 8192, logs_mib = 1024 }
      shared      = { cpu_millis = 1000, memory_mib = 2048, data_growth_mib = 2048, backups_mib = 0, logs_mib = 512 }
    }
  }
  expect_failures = [var.resource_budgets]
}
