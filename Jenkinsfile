pipeline {
  agent none
  options {
    disableConcurrentBuilds()
    disableRestartFromStage()
    skipDefaultCheckout()
  }
  parameters {
    booleanParam(name: 'DEPLOY', defaultValue: false, description: '운영 이미지 게시 및 배포')
    choice(name: 'RECOVERY', choices: ['unverified', 'compatible', 'bootstrap'], description: '이전 이미지와 스키마 호환성 확인 또는 빈 DB 최초 설치')
  }
  stages {
    stage('CI') {
      agent { label 'docs-hunter-ci' }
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
            sh 'pnpm install --frozen-lockfile'
            sh 'bash ops/test.sh'
            sh 'bash ops/check.sh'
          }
        }
        stage('Images') {
          steps { sh 'bash script/compose-build.sh' }
        }
        stage('Mock acceptance') {
          steps {
            sh 'pnpm --filter @hunter/acceptance exec playwright install chromium'
            sh 'SKIP_BUILD=1 bash script/compose-test.sh'
          }
        }
        stage('Publish') {
          when { branch 'main'; expression { params.DEPLOY && !env.CHANGE_ID } }
          steps {
            script {
              if (params.RECOVERY == 'unverified') {
                error('DB 호환성과 복구 절차를 먼저 확인하세요.')
              }
              timeout(time: 30, unit: 'MINUTES') {
                input message: "${env.REVISION} 공급자 검증과 DB 복구 검토 완료 (${params.RECOVERY}). 게시 및 운영 배포를 승인합니까?", submitter: 'docs-hunter-release'
              }
            }
            withCredentials([usernamePassword(credentialsId: 'docs-hunter-registry', usernameVariable: 'REGISTRY_USER', passwordVariable: 'REGISTRY_PASSWORD')]) {
              sh 'bash ops/publish.sh'
            }
            archiveArtifacts artifacts: 'images.env,compose.yaml', fingerprint: true
            stash name: 'release', includes: 'images.env,compose.yaml,ops/deploy.sh,ops/smoke.mjs'
          }
        }
      }
    }
    stage('Deploy and smoke') {
      when {
        beforeAgent true
        branch 'main'
        expression { params.DEPLOY && !env.CHANGE_ID }
      }
      agent { label 'docs-hunter-production' }
      steps {
        deleteDir()
        unstash 'release'
        sh 'bash ops/deploy.sh'
      }
    }
  }
}
