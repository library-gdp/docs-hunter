pipeline {
  agent { label 'docker-host' }
  parameters {
    string(name: 'CI_RUN_ID', defaultValue: '', trim: true, description: '현재 main 커밋의 성공한 GitHub Actions CI 실행 ID (최신 시도)')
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
    stage('Fetch release') {
      agent {
        docker {
          image 'node:24.20.0-bookworm'
          reuseNode true
        }
      }
      steps {
        withCredentials([string(credentialsId: 'docs-hunter-actions-read', variable: 'ACTIONS_TOKEN')]) {
          sh 'node deploy/fetch-release.mjs'
        }
        archiveArtifacts artifacts: 'deploy/images.env,deploy/compose.yaml', fingerprint: true
        // production-config.mjs loads yaml from @hunter/auth.
        sh 'corepack pnpm --filter @hunter/auth install --prod --frozen-lockfile --ignore-scripts'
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
      deleteDir()
    }
  }
}
