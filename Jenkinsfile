pipeline {
  agent { label 'docker-host' }
  triggers {
    // Jenkins treats H/1 like H (one minute per hour). A single trigger ORs its lines.
    cron('H/1 * * * *\n* * * * *')
  }
  parameters {
    booleanParam(name: 'BOOTSTRAP', defaultValue: false, description: '최초 계정·프로젝트 생성 (current가 없어야 함, 운영 스모크 생략)')
    booleanParam(name: 'MIGRATE_DOCUMENT_VOLUME', defaultValue: false, description: 'DB 본문을 문서 볼륨으로 최초 1회 이관 (쓰기 차단 필수, 서비스 중단, 기존 본문 열 삭제)')
    booleanParam(name: 'SMOKE_TEST', defaultValue: false, description: '일반 배포 후 실제 문서 렌더링 검사 (최초 설치 시 무시)')
  }
  options {
    buildDiscarder(logRotator(numToKeepStr: '240'))
    disableConcurrentBuilds()
    disableRestartFromStage()
  }
  environment {
    HOME = "${env.WORKSPACE}/.ci-home"
    CI = 'true'
  }
  stages {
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
        script {
          def timer = currentBuild.getBuildCauses('hudson.triggers.TimerTrigger$TimerTriggerCause').size() > 0
          if (!timer && currentBuild.getBuildCauses('hudson.model.Cause$UserIdCause').isEmpty()) {
            error('Only timer and user builds may deploy')
          }
          def sshCredentials = [
            sshUserPrivateKey(credentialsId: 'docs-hunter-prod-ssh', keyFileVariable: 'PROD_KEY', usernameVariable: 'PROD_USER'),
            file(credentialsId: 'docs-hunter-prod-known-hosts', variable: 'PROD_KNOWN_HOSTS')
          ]
          def selection = ''
          if (timer) {
            withCredentials(sshCredentials) {
              catchError(buildResult: 'UNSTABLE', stageResult: 'UNSTABLE', catchInterruptions: false,
                         message: 'Image check failed. Skipping deployment.') {
                selection = sh(script: 'bash deploy/production.sh --poll', returnStdout: true).trim()
              }
            }
            if (!selection) return
          }

          def bootstrap = !timer && params.BOOTSTRAP
          def migrate = !timer && params.MIGRATE_DOCUMENT_VOLUME
          def smoke = !timer && !bootstrap && params.SMOKE_TEST
          if (bootstrap && migrate) {
            error('BOOTSTRAP and MIGRATE_DOCUMENT_VOLUME are mutually exclusive')
          }
          // Only a deployment needs yaml from @hunter/auth and the database credentials.
          sh 'corepack pnpm --filter @hunter/auth install --prod --frozen-lockfile --ignore-scripts'
          def credentials = sshCredentials + [
            usernamePassword(credentialsId: 'docs-hunter-prod-postgres', usernameVariable: 'POSTGRES_USER', passwordVariable: 'POSTGRES_PASSWORD')
          ]
          if (bootstrap) {
            credentials.add(usernamePassword(credentialsId: 'docs-hunter-prod-bootstrap', usernameVariable: 'AUTH_USERNAME', passwordVariable: 'AUTH_PASSWORD'))
          } else if (smoke) {
            credentials.add(string(credentialsId: 'docs-hunter-prod-smoke-token', variable: 'SMOKE_TOKEN'))
          }
          withCredentials(credentials) {
            withEnv(["BOOTSTRAP=${bootstrap}", "MIGRATE_DOCUMENT_VOLUME=${migrate}", "SMOKE_TEST=${smoke}", "SELECTION=${selection}"]) {
              sh(timer ? 'bash deploy/production.sh --auto "$SELECTION"' : 'bash deploy/production.sh')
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
