pipeline {
  agent { label 'docker-host' }
  parameters {
    booleanParam(name: 'BOOTSTRAP', defaultValue: false, description: '최초 계정·프로젝트 생성 (current가 없어야 함, 운영 스모크 생략)')
    booleanParam(name: 'SMOKE_TEST', defaultValue: false, description: '일반 배포 후 실제 문서 렌더링 검사 (최초 설치 시 무시)')
  }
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
      steps {
        withCredentials([usernamePassword(credentialsId: 'gdp-docker-common-credentials', usernameVariable: 'REGISTRY_USER', passwordVariable: 'REGISTRY_PASSWORD')]) {
          sh 'sh deploy/publish.sh'
        }
        archiveArtifacts artifacts: 'deploy/images.env,deploy/compose.yaml', fingerprint: true
      }
    }
    stage('Deploy Production') {
      agent {
        docker {
          image 'node:24.20.0-bookworm'
          reuseNode true
          // OpenSSH needs a passwd entry for the Jenkins agent UID.
          args '--add-host=host.docker.internal:host-gateway -v /etc/passwd:/etc/passwd:ro'
        }
      }
      steps {
        withCredentials([
          usernamePassword(credentialsId: 'docs-hunter-prod-postgres', usernameVariable: 'POSTGRES_USER', passwordVariable: 'POSTGRES_PASSWORD'),
          sshUserPrivateKey(credentialsId: 'docs-hunter-prod-ssh', keyFileVariable: 'PROD_KEY', usernameVariable: 'PROD_USER'),
          file(credentialsId: 'docs-hunter-prod-known-hosts', variable: 'PROD_KNOWN_HOSTS')
        ]) {
          script {
            if (params.BOOTSTRAP) {
              withCredentials([usernamePassword(credentialsId: 'docs-hunter-prod-bootstrap', usernameVariable: 'AUTH_USERNAME', passwordVariable: 'AUTH_PASSWORD')]) {
                sh 'BOOTSTRAP=true bash deploy/production.sh'
              }
            } else if (params.SMOKE_TEST) {
              withCredentials([string(credentialsId: 'docs-hunter-prod-smoke-token', variable: 'SMOKE_TOKEN')]) {
                sh 'BOOTSTRAP=false SMOKE_TEST=true bash deploy/production.sh'
              }
            } else {
              sh 'BOOTSTRAP=false SMOKE_TEST=false bash deploy/production.sh'
            }
          }
        }
      }
    }
  }
  post {
    cleanup {
      script {
        try {
          if (env.IMAGE_TAG && fileExists('deploy/cleanup-images.sh')) {
            if (sh(script: 'sh deploy/cleanup-images.sh', returnStatus: true) != 0) {
              echo 'Warning: CI image cleanup incomplete. Check Docker logs above.'
            }
          }
        } finally {
          deleteDir()
        }
      }
    }
  }
}
