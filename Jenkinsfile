pipeline {
  agent { label 'docker-host' }
  options {
    disableConcurrentBuilds()
    disableRestartFromStage()
  }
  environment {
    HOME = "${env.WORKSPACE}/.ci-home"
    CI = 'true'
  }
  stages {
    stage('Prepare') {
      agent {
        docker {
          image 'docker:29-cli'
          reuseNode true
        }
      }
      steps {
        sh '''
          mkdir -p "$HOME/bin" "$HOME/.docker/cli-plugins"
          cp /usr/local/bin/docker "$HOME/bin/"
          cp /usr/local/libexec/docker/cli-plugins/docker-compose "$HOME/.docker/cli-plugins/"
        '''
      }
    }
    stage('Verify') {
      agent {
        docker {
          image 'node:24.20.0-bookworm'
          reuseNode true
          args "--network host --group-add ${env.DOCKER_GID} -v /var/run/docker.sock:/var/run/docker.sock"
        }
      }
      steps {
        script {
          env.REVISION = sh(returnStdout: true, script: 'git rev-parse HEAD').trim()
          env.IMAGE_PREFIX = 'docs-hunter-ci'
          env.IMAGE_TAG = "${env.REVISION}-${env.BUILD_NUMBER}"
        }
        sh '''
          export PATH="$HOME/bin:$PATH"
          npm install -g --prefix "$HOME" "$(node -p 'require("./package.json").packageManager')" --no-audit --no-fund
          pnpm install --frozen-lockfile
          bash deploy/test.sh
          bash deploy/check.sh
          cp /usr/local/bin/node "$HOME/bin/"
        '''
      }
    }
    stage('Images') {
      agent {
        docker {
          image 'docker:29-cli'
          reuseNode true
          args "--group-add ${env.DOCKER_GID} -v /var/run/docker.sock:/var/run/docker.sock"
        }
      }
      steps {
        sh '''
          sh deploy/compose-build.sh
          sh deploy/check-images.sh
        '''
      }
    }
    stage('Mock acceptance') {
      agent {
        docker {
          image 'mcr.microsoft.com/playwright:v1.66.0-noble'
          reuseNode true
          args "--network host --group-add ${env.DOCKER_GID} -v /var/run/docker.sock:/var/run/docker.sock"
        }
      }
      steps {
        sh 'PATH="$HOME/bin:$PATH" SKIP_BUILD=1 bash deploy/compose-test.sh'
      }
    }
    stage('Publish') {
      agent {
        docker {
          image 'docker:29-cli'
          reuseNode true
          args "--group-add ${env.DOCKER_GID} -v /var/run/docker.sock:/var/run/docker.sock"
        }
      }
      when { beforeAgent true; branch 'main'; expression { !env.CHANGE_ID } }
      steps {
        withCredentials([usernamePassword(credentialsId: 'docs-hunter-registry', usernameVariable: 'REGISTRY_USER', passwordVariable: 'REGISTRY_PASSWORD')]) {
          sh 'sh deploy/publish.sh'
        }
        archiveArtifacts artifacts: 'deploy/images.env,deploy/compose.yaml', fingerprint: true
      }
    }
  }
  post {
    cleanup {
      deleteDir()
    }
  }
}
