pipeline {
  agent {
    docker {
      label 'docker-host'
      image 'docs-hunter-ci:local'
      args "--network host --group-add ${env.DOCKER_GID} -v /var/run/docker.sock:/var/run/docker.sock"
    }
  }
  options {
    disableConcurrentBuilds()
    disableRestartFromStage()
    skipDefaultCheckout()
  }
  environment {
    HOME = '/tmp/jenkins'
    CI = 'true'
  }
  stages {
    stage('Verify') {
      steps {
        deleteDir()
        checkout scm
        script {
          env.REVISION = sh(returnStdout: true, script: 'git rev-parse HEAD').trim()
          env.IMAGE_PREFIX = 'docs-hunter-ci'
          env.IMAGE_TAG = "${env.REVISION}-${env.BUILD_NUMBER}"
        }
        sh 'mkdir -p "$HOME" && pnpm install --frozen-lockfile'
        sh 'bash deploy/test.sh'
        sh 'bash deploy/check.sh'
      }
    }
    stage('Images') {
      steps { sh 'bash deploy/compose-build.sh' }
    }
    stage('Mock acceptance') {
      steps {
        sh 'SKIP_BUILD=1 bash deploy/compose-test.sh'
      }
    }
    stage('Publish') {
      when { branch 'main'; expression { !env.CHANGE_ID } }
      steps {
        withCredentials([usernamePassword(credentialsId: 'docs-hunter-registry', usernameVariable: 'REGISTRY_USER', passwordVariable: 'REGISTRY_PASSWORD')]) {
          sh 'bash deploy/publish.sh'
        }
        archiveArtifacts artifacts: 'deploy/images.env,deploy/compose.yaml', fingerprint: true
      }
    }
  }
}
