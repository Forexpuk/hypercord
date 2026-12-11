variables {
  environments = {
    development = { hostname = "dev.example.test", host_id = "shared-vps", state_key = "dev", network_id = "dev-net" }
    staging     = { hostname = "stage.example.test", host_id = "shared-vps", state_key = "stage", network_id = "stage-net" }
    production  = { hostname = "prod.example.test", host_id = "shared-vps", state_key = "prod", network_id = "prod-net" }
  }
}

run "single_vps_inventory" {
  command = plan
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
